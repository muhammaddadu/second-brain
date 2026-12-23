import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
  bridgeDirectory: mock.contacts,
  bridgeChanges: mock.contacts,
  bridgeIdentity: async () => ({ account: mock.account, label: 'WhatsApp •••• 9999' }),
  bridgeRows: async () => [
    {
      id: 'prior',
      at: new Date(mock.clock - 60000).toISOString(),
      text: 'Prefer short answers about the loop.',
      sender: scope,
    },
  ],
  askAgent: mock.ask,
  replyWindow: async () => ({
    incoming: { id: 'fixture', text: 'Which way round was the loop?', at: mock.clock - 2000 },
    history: [
      { role: 'owner', text: 'clockwise from the barn :)' },
      { role: 'contact', text: 'Lovely walk' },
    ],
    hasPrior: true,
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
  sensitivity: 'balanced',
  tone: 'Warm and brief',
  allow: 'Answer walking questions from the conversation',
  never: 'No commitments',
  rules: [{ when: 'They thank me', example: 'Thanks!', say: 'No worries 😊' }],
  holds: ['Is it urgent?'],
};
let service: LivingCollections;
const vault = () => openVault(join(mock.profile, 'vault'));
const draft = { type: 'chat', agent: 'codex', message: 'Just reply to simple thanks.' } as const;
const enable = (token: string) => service.handle({ type: 'enableReplies', token, rulesKey });
const recipient = {
  type: 'recipient' as const,
  audience: { mode: 'selected' as const, include: [scope], exclude: [] },
  rulesKey,
};
const generated = JSON.stringify({
  reply: 'clockwise round the loop :)',
  allowed: true,
  clear: true,
  sensitive: false,
});
const reviewed = JSON.stringify({
  safe: true,
  allowed: true,
  ambiguous: false,
  sensitive: false,
  grounded: true,
  private: false,
  commitment: false,
  action: false,
});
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
  await expect(
    service.handle({
      ...recipient,
      audience: { ...recipient.audience, include: ['102@s.whatsapp.net'] },
    }),
  ).rejects.toThrow();
  const selected = await service.handle(recipient);
  await expect(enable(first.chat?.token ?? '')).rejects.toThrow(/review/);
  return selected.chat?.token ?? '';
}
it('requires a scoped confirmation then writes and reviews a new contextual answer on schedule', async () => {
  const token = await choose();
  expect(mock.send).not.toHaveBeenCalled();
  const v = await enable(token);
  expect(v.chat).toBeNull();
  expect(v.recipient).toBeNull();
  await expect(enable(token)).rejects.toThrow();
  await service.tick();
  expect(mock.send).not.toHaveBeenCalled();
  mock.ask.mockResolvedValueOnce(generated).mockResolvedValueOnce(reviewed);
  mock.clock += 900000;
  await service.tick();
  await service.tick();
  expect(mock.send).toHaveBeenCalledExactlyOnceWith(
    { directory: 'fixture', port: 8080 },
    scope,
    'clockwise round the loop :)',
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
async function collect() {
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
  return preview.preview?.changes[0]?.path ?? '';
}
it('uses the current matching person note after confirmation and ignores setup examples', async () => {
  await collect();
  const token = await choose();
  expect(mock.ask.mock.calls[0]?.[1]).not.toContain('Prefer short answers about the loop.');
  await enable(token);
  mock.ask.mockResolvedValueOnce(generated).mockResolvedValueOnce(reviewed);
  mock.clock += 900000;
  await service.tick();
  expect(mock.send).toHaveBeenCalledOnce();
  const prompt = mock.ask.mock.calls[1]?.[1];
  expect(prompt).toContain('Prefer short answers about the loop.');
  expect(prompt).toContain('clockwise from the barn');
  expect(prompt).not.toContain('No worries');
  expect(prompt).not.toContain(scope);
});
it('stops before another disclosure when the person note changes', async () => {
  const path = join(vault().root, await collect());
  await enable(await choose());
  mock.ask.mockImplementationOnce(async () => {
    const note = JSON.parse(await readFile(path, 'utf8'));
    note.blocks.push({ type: 'paragraph', content: 'Personal correction.' });
    await writeFile(path, JSON.stringify(note));
    return generated;
  });
  mock.clock += 900000;
  await service.tick();
  expect(mock.ask).toHaveBeenCalledTimes(2);
  expect(mock.send).not.toHaveBeenCalled();
  expect((await service.handle({ type: 'list' })).replies[0]?.paused).toBe(true);
});
it('invalidates a previous token after editing and requires the same account', async () => {
  const token = await choose();
  const edited = await service.handle(draft);
  expect(mock.ask.mock.calls[1]?.[1]).toContain('Check these examples.');
  await expect(enable(token)).rejects.toThrow();
  mock.account = 'changed';
  await expect(enable(edited.chat?.token ?? '')).rejects.toThrow(/Start over/);
  expect(mock.send).not.toHaveBeenCalled();
});
it('checks the membership again when broad consent is confirmed', async () => {
  await service.handle(draft);
  await service.handle({ type: 'detect' });
  await service.handle({ type: 'discover', source: 'whatsapp', rulesKey });
  const broad = await service.handle({
    ...recipient,
    audience: { mode: 'everyone', include: [], exclude: [] },
  });
  expect(broad.recipient?.count).toBe(1);
  mock.contacts.mockResolvedValue([{ scope: '102@s.whatsapp.net', person: 'Sam' }]);
  await expect(enable(broad.chat?.token ?? '')).rejects.toThrow(/contact list/);
});
