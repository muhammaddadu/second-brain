import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openVault } from '../vault.js';
import { captureAudience, matchesAudience } from './audience.js';
import { type Audience, type CollectionSpec, digest, type Entry } from './model.js';
import { vaultKey } from './notes.js';
import { CollectionStore } from './schedule.js';
import type { Contact } from './sources.js';

const account = digest('999');
const A = '101@s.whatsapp.net',
  B = '102@s.whatsapp.net',
  C = '103@s.whatsapp.net',
  D = '104@s.whatsapp.net';
const rules = digest('');
const start = Date.parse('2026-02-01T12:00:00Z');
let root: string;
let now: number;
let contacts: Contact[];
let messages: Entry[];
const vault = () => openVault(join(root, 'vault'));
const entry = (sender: string, text: string, id = 'same', at = now - 1000) => ({
  sender,
  id,
  text,
  at: new Date(at).toISOString(),
});
const spec: CollectionSpec = {
  kind: 'linked',
  source: 'whatsapp',
  person: 'Everyone',
  scope: 'all',
  project: 'Walks',
  minutes: 15,
  agent: 'local',
  host: 'manual',
  depth: 'brief',
  days: 1,
};
const read = vi.fn(async (s: CollectionSpec) => ({
  account,
  entries: messages.filter((m) => m.sender === s.scope),
}));
const open = () =>
  CollectionStore.open(root, vault(), {
    read,
    current: () => true,
    now: () => now,
    analyse: async () => [],
    directory: async () => contacts,
  });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'audience-'));
  await mkdir(vault().root);
  now = start;
  contacts = [
    { scope: A, person: 'Sam', firstAt: start - 5000 },
    { scope: B, person: 'Sam', firstAt: start - 5000 },
  ];
  messages = [entry(A, 'Bring the blue tent.'), entry(B, 'Check the red marker.')];
  read.mockClear();
});
afterEach(() => rm(root, { recursive: true, force: true }));
async function preview(mode: Audience['mode'], exclude: string[] = []) {
  const store = await open();
  const audience = { mode, include: [], exclude };
  const snapshot = captureAudience(audience, contacts, account, 'WhatsApp masked', now);
  return store.preview({ ...spec, audience }, rules, 'fixture', undefined, account, snapshot);
}
async function install(mode: Audience['mode'], exclude: string[] = []) {
  const plan = await preview(mode, exclude);
  await (await open()).approve(plan);
  return plan.job.id;
}
it('separates namesakes and preserves destinations after a rename, repeat and first future message', async () => {
  const id = await install('everyone');
  const store = await open();
  expect((await store.list())[0]?.total).toBe(2);
  expect((await store.context(account, A, 'tent')).lines.join()).toContain('blue tent');
  expect((await store.context(account, A, 'Hello, how are you today?')).lines).toEqual([]);
  expect((await store.context(account, B, 'tent')).lines.join()).not.toContain('blue tent');
  expect((await store.context('another', A, 'tent')).lines).toEqual([]);
  await expect(preview('existing')).rejects.toThrow(/already/);
  const project = join(vault().root, 'Projects', 'Walks.note.json');
  const note = JSON.parse(await readFile(project, 'utf8'));
  note.blocks.push({ type: 'paragraph', content: 'Manual observation' });
  await writeFile(project, JSON.stringify(note));
  now += 900000;
  contacts = [
    { scope: A, person: 'New name' },
    { scope: C, person: 'Sam', firstAt: now - 1000 },
  ];
  messages.push(
    entry(C, 'Do not import history.', 'old', start - 2000),
    entry(C, 'Follow the ridge.'),
    entry(A, 'The footbridge is open.', 'next'),
  );
  await store.run(id, 'manual');
  await (await open()).run(id, 'manual');
  expect((await store.list())[0]).toMatchObject({ count: 0, total: 4, error: '', paused: false });
  const saved = await readFile(project, 'utf8');
  expect(saved).toContain('Manual observation');
  expect(saved).not.toContain('Do not import history.');
  expect(saved.match(/Follow the ridge/g)).toHaveLength(1);
  expect(await readdir(join(vault().root, 'People'))).toHaveLength(3);
  await store.exclude(id, A);
  expect((await store.context(account, A, 'tent')).lines).toEqual([]);
});
it.each(['existing', 'everyone', 'new'] as const)(
  'enforces %s boundaries, future exclusions and delayed history on restart',
  async (mode) => {
    const id = await install(mode, [B, D]);
    const store = await open();
    expect((await store.list())[0]?.total).toBe(mode === 'new' ? 0 : 1);
    now += 900000;
    contacts.push(
      { scope: C, person: 'Another Sam', firstAt: now - 1000 },
      { scope: D, person: 'Excluded', firstAt: now - 1000 },
      { scope: '105@s.whatsapp.net', person: 'Old', firstAt: start - 60000 },
      { scope: '999@s.whatsapp.net', person: 'Self' },
      { scope: '101@g.us', person: 'Group' },
    );
    messages.push(
      entry(C, 'New arrival'),
      entry(D, 'Never read'),
      entry('105@s.whatsapp.net', 'Late sync'),
      entry(A, 'Next walk', 'next'),
    );
    read.mockClear();
    await store.run(id, 'manual');
    expect((await store.list())[0]?.error).toBe('');
    const seen = read.mock.calls.map(([s]) => s.scope);
    expect(seen).toEqual(
      mode === 'new' ? [C] : mode === 'existing' ? [A] : [A, C, '105@s.whatsapp.net'],
    );
    await store.exclude(id, C);
    read.mockClear();
    await (await open()).run(id, 'manual');
    expect(read.mock.calls.some(([s]) => s.scope === C)).toBe(false);
  },
);
it('rejects changed coverage between review and activation and tampered scheduled access', async () => {
  const plan = await preview('existing');
  contacts.push({ scope: C, person: 'New' });
  const store = await open();
  await expect(store.approve(plan)).rejects.toThrow(/changed/);
  await install('existing');
  const file = join(root, `collections-${await vaultKey(vault())}.json`);
  const raw = await readFile(file, 'utf8');
  await writeFile(file, raw.replaceAll('"existing"', '"everyone"'));
  await expect(store.list()).rejects.toThrow(/repair/);
});
it('matches direct phone addresses only and never permits fabricated selected contacts', () => {
  const audience: Audience = { mode: 'everyone', include: [], exclude: [D] };
  const include = matchesAudience(
    captureAudience(audience, contacts, account, 'label', now),
    account,
  );
  for (const id of [
    D,
    '999@s.whatsapp.net',
    '0@s.whatsapp.net',
    '101@lid',
    '101@g.us',
    'status@broadcast',
  ])
    expect(include(id)).toBe(false);
  expect(() =>
    captureAudience(
      { mode: 'selected', include: [C], exclude: [] },
      contacts,
      account,
      'label',
      now,
    ),
  ).toThrow();
});
