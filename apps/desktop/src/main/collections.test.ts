import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AssistantPlan, digest, openVault, vaultKey } from '@brain/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LivingCollections } from './collections';

const mock = vi.hoisted(() => ({
  profile: '',
  account: 'fixture-account',
  clock: 0,
  ask: vi.fn(),
  send: vi.fn(),
  contacts: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => mock.profile },
  dialog: {},
  safeStorage: {},
  shell: {},
}));
vi.mock('@brain/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@brain/core')>()),
  detectSetup: async () => ({
    readiness: { whatsapp: 'connected', outlook: 'missing', managed: false, build: false },
    bridge: { directory: 'fixture', port: 8080 },
  }),
  bridgeAccount: async () => mock.account,
  bridgeStatus: async () => ({ connected: true, paired: true }),
  runnerReady: async () => true,
  bridgeContacts: mock.contacts,
  bridgeRows: async () => [
    {
      id: 'prior',
      at: new Date(mock.clock - 60000).toISOString(),
      text: 'Prefer short answers.',
      sender: scope,
    },
  ],
  askAgent: mock.ask,
  replyWindow: async () => ({
    incoming: { id: 'fixture', text: 'Thanks!', at: mock.clock - 2000 },
    lastOwn: 0,
    blocked: false,
  }),
  sendDirectReply: mock.send,
}));
const scope = '101@s.whatsapp.net';
const rulesKey = digest('');
const plan: AssistantPlan = {
  mode: 'replies',
  source: 'whatsapp',
  kind: 'linked',
  people: [],
  project: '',
  minutes: 15,
  sensitivity: 'strict',
  tone: 'Warm and brief',
  allow: 'Simple thanks',
  never: 'No requests',
  rules: [{ when: 'They thank me', example: 'Thanks!', say: 'No worries 😊' }],
  holds: ['Is it urgent?'],
};
let service: LivingCollections;
const vault = () => openVault(join(mock.profile, 'vault'));
const draft = { type: 'chat', agent: 'codex', message: 'Just reply to simple thanks.' } as const;
const enable = (token: string) => service.handle({ type: 'enableReplies', token, rulesKey });
const recipient = { type: 'recipient', scope, rulesKey } as const;
beforeEach(async () => {
  vi.clearAllMocks();
  mock.profile = await mkdtemp(join(tmpdir(), 'collection main-'));
  mock.clock = Date.parse('2026-01-04T12:00:00.000Z');
  vi.spyOn(Date, 'now').mockImplementation(() => mock.clock);
  await mkdir(vault().root);
  mock.contacts.mockResolvedValue([{ scope, person: 'Rowan' }]);
  mock.ask.mockResolvedValue(
    JSON.stringify({ plan, ready: true, answer: 'Check these examples.' }),
  );
  mock.send.mockImplementation(async (_bridge, _scope, _text, guard) => {
    await guard();
  });
  mock.account = 'fixture-account';
  service = new LivingCollections(vault());
});
afterEach(async () => {
  service.close();
  vi.restoreAllMocks();
  await rm(mock.profile, { recursive: true, force: true });
});
async function choose() {
  const first = await service.handle(draft);
  await service.handle({ type: 'detect' });
  expect(mock.contacts).not.toHaveBeenCalled();
  await service.handle({ type: 'discover', source: 'whatsapp', rulesKey });
  await expect(service.handle({ ...recipient, scope: '102@s.whatsapp.net' })).rejects.toThrow();
  const selected = await service.handle(recipient);
  await expect(enable(first.chat?.token ?? '')).rejects.toThrow(/review/);
  return selected.chat?.token ?? '';
}
it('requires a scoped confirmation then checks and sends only the approved text on schedule', async () => {
  const token = await choose();
  expect(mock.send).not.toHaveBeenCalled();
  const v = await enable(token);
  expect(v.chat).toBeNull();
  expect(v.recipient).toBeNull();
  await expect(enable(token)).rejects.toThrow();
  await service.tick();
  expect(mock.send).not.toHaveBeenCalled();
  mock.ask
    .mockResolvedValueOnce('{"intent":"thanks","allowed":true,"clear":true,"sensitive":false}')
    .mockResolvedValueOnce('{"intent":"thanks","safe":true,"conflict":false,"ambiguous":false}');
  mock.clock += 900000;
  await service.tick();
  await service.tick();
  expect(mock.send).toHaveBeenCalledExactlyOnceWith(
    { directory: 'fixture', port: 8080 },
    scope,
    'No worries 😊',
    expect.any(Function),
  );
  expect((await service.handle({ type: 'list' })).replies[0]?.sent).toBe(1);
});
it('keeps pause available when a damaged notes schedule suppresses all checks', async () => {
  const { replies } = await enable(await choose());
  await writeFile(join(mock.profile, `collections-${await vaultKey(vault())}.json`), 'corrupt');
  mock.clock += 900000;
  await service.tick();
  expect(mock.ask).toHaveBeenCalledTimes(1);
  const view = await service.handle({ type: 'pauseReplies', id: replies[0]?.id ?? '' });
  expect(view.replies[0]?.paused).toBe(true);
  expect(view.fault).toContain('stopped');
});
it('reads context only for a matching collected person, validates the selected line and locks the account', async () => {
  await service.handle({ type: 'detect' });
  const preview = await service.handle({
    type: 'preview',
    rulesKey,
    spec: {
      source: 'whatsapp',
      kind: 'people',
      scope,
      person: 'Rowan',
      project: 'Walks',
      days: 1,
      host: 'manual',
      agent: 'local',
      depth: 'brief',
      minutes: 15,
    },
  });
  await service.handle({ type: 'approve', token: preview.preview?.token ?? '' });
  const token = await choose();
  const read = await service.handle({ type: 'readContext' });
  const line = read.recipient?.context.find((s) => s.includes('Prefer short answers.'));
  expect(line).toBeTruthy();
  expect(mock.ask.mock.calls[0]?.[1]).not.toContain('Prefer short answers.');
  await expect(service.handle({ ...draft, context: 'unrelated' })).rejects.toThrow(/Select/);
  const edited = await service.handle({ ...draft, context: line ?? '' });
  expect(mock.ask.mock.calls[1]?.[1]).toContain('Prefer short answers.');
  expect(mock.ask.mock.calls[1]?.[1]).toContain('Check these examples.');
  await expect(enable(token)).rejects.toThrow();
  mock.account = 'changed';
  await expect(enable(edited.chat?.token ?? '')).rejects.toThrow(/Start over/);
  expect(mock.send).not.toHaveBeenCalled();
});
