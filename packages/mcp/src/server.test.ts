/**
 * E6 acceptance: a scripted MCP client (in-memory transport, same protocol as stdio) runs the
 * canonical flow against a fixture vault with rules — fetch rules → search for placement → update
 * an existing note and create a new one where the rules mandate — asserting on the resulting files.
 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  importMarkdownAsNote,
  initVault,
  MCP_INSTRUCTIONS,
  markdownToBlocks,
  memoryInbox,
  openVault,
  readNote,
  reviewLesson,
  setMemoryProject,
  TRASH_DIRNAME,
  updateNoteBlocks,
  writeRules,
} from '@brain/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createVaultServer } from './server.js';

let root: string;
let client: Client;

/** Every file currently sitting in the vault trash, recursively (flattened names). */
async function listTrashedNames(vaultRoot: string): Promise<string[]> {
  const names: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(join(dir, entry.name));
      else names.push(entry.name);
    }
  };
  await walk(join(vaultRoot, '.brain', TRASH_DIRNAME)).catch(() => {});
  return names;
}

/** Call a tool and return its text payload (throws on tool error). */
async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  if (result.isError) throw new Error(first?.text ?? 'tool error');
  return first?.text ?? '';
}

async function revision(path: string) {
  return (await call('read_note', { path })).match(/^baseHash: (\w+)/)?.[1];
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'brain-mcp-'));
  await initVault(root);
  const vault = openVault(root);
  await writeRules(
    vault,
    '# Rules\n\nDaily summaries go in `Journal/` as `YYYY-MM-DD.note.json`. Project updates belong in the matching `Projects/<name>/index.note.json`.\n',
  );
  await importMarkdownAsNote(vault, 'Projects/alpha/index.note.json', '# Alpha\n\nKickoff done.', {
    title: 'Alpha',
    tags: ['project'],
  });

  const server = createVaultServer(vault);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(clientTransport);
});

afterAll(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});

it('sends standing instructions to the client on connect (E13 / ADR 0014)', () => {
  // The prompt-layer floor: this text reaches the agent's system prompt before any tool is called,
  // and is the only ambient layer available when hooks aren't installed. Asserting on what the
  // *client* received, not on what the server was configured with — the delivery is the feature.
  expect(client.getInstructions()).toBe(MCP_INSTRUCTIONS);
});

it('states when to reach for each tool, not just what it does (E13 / ADR 0014)', async () => {
  // A capability description does not change behaviour; a trigger condition does. Every write tool
  // must point at the rules, and search must say when to search — that is what makes the vault get
  // used without the owner asking.
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((t) => [t.name, t.description ?? '']));
  for (const write of ['create_note', 'update_note', 'move_note']) {
    expect(byName.get(write), write).toMatch(/read the vault rules first/i);
  }
  expect(byName.get('search')).toMatch(/before asking them to repeat themselves/i);
  expect(byName.get('get_rules')).toMatch(/call this before/i);
});

it('lists every registered tool', async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  expect(names).toEqual([
    'create_note',
    'get_rules',
    'list_tree',
    'move_note',
    'propose_memory',
    'read_note',
    'recall',
    'recall_memory',
    'search',
    'setup_collection',
    'trash_note',
    'update_note',
  ]);
});

it('allows proposal and recall only after desktop review, separate from note search', async () => {
  const vault = openVault(root);
  const project = await setMemoryProject(vault, root, true);
  const args = {
    project,
    title: 'Orchid routing',
    lesson: 'Prefer endpoint aliases.',
    source: 'fixture',
    evidence: 'private result',
  };
  await call('propose_memory', { ...args, status: 'approved' });
  const query = { project, query: args.title };
  expect(await call('recall_memory', query)).toBe('[]');
  expect(await call('search', { query: 'Orchid' })).not.toContain('Orchid routing');
  const item = (await memoryInbox(vault))[0]?.lessons[0];
  if (!item) throw new Error('Missing proposal');
  await reviewLesson(vault, project, { id: item.id, revision: item.revision, status: 'approved' });
  const result = await call('recall_memory', query);
  expect(result).toContain(args.lesson);
  expect(result).not.toContain(args.evidence);
  const change = { ...args, lesson: 'Prefer endpoint aliases with a fallback.' };
  const match = JSON.parse(await call('propose_memory', change));
  expect(match).toMatchObject({
    created: false,
    status: 'approved',
    current: { lesson: args.lesson },
  });
  expect(await call('propose_memory', { ...change, enhance: match.reference })).toContain(
    '"created":true',
  );
  expect(await call('recall_memory', query)).toBe(result);
});

it('recall returns shared-tag neighbours from a seed note', async () => {
  const vault = openVault(root);
  await importMarkdownAsNote(vault, 'People/Maya.note.json', 'Likes walkable hotels.', {
    title: 'Maya',
    tags: ['people'],
  });
  await importMarkdownAsNote(vault, 'Journal/prefs.note.json', 'Maya prefers quiet lobbies.', {
    title: 'Prefs',
    tags: ['people'],
  });

  const raw = await call('recall', { path: 'People/Maya.note.json', hops: 1 });
  const parsed = JSON.parse(raw) as { hits: Array<{ path: string; distance: number }> };
  expect(parsed.hits.some((h) => h.path === 'Journal/prefs.note.json')).toBe(true);
  expect(parsed.hits.find((h) => h.path === 'Journal/prefs.note.json')?.distance).toBe(1);
});

it('runs the canonical flow: rules → search → update existing → create per rules', async () => {
  // 1. The agent fetches the owner's rules before writing.
  const rules = await call('get_rules');
  expect(rules).toContain('Journal/');
  expect(rules).toContain('Projects/<name>/index.note.json');

  // 2. It searches for where project updates live.
  const hits = JSON.parse(await call('search', { query: 'kickoff' })) as Array<{ path: string }>;
  expect(hits[0]?.path).toBe('Projects/alpha/index.note.json');

  // 3. It updates that existing note…
  await call('update_note', {
    baseHash: await revision('Projects/alpha/index.note.json'),
    path: 'Projects/alpha/index.note.json',
    content: '# Alpha\n\nKickoff done. Shipped the first milestone today.',
  });
  const updated = await call('read_note', { path: 'Projects/alpha/index.note.json' });
  expect(updated).toContain('first milestone');

  // 4. …and creates the daily summary where the rules mandate.
  await call('create_note', {
    path: 'Journal/2026-07-09.note.json',
    title: 'Daily summary',
    tags: ['journal'],
    content: 'Summarised the day: milestone shipped.',
  });
  const vault = openVault(root);
  const note = await readNote(vault, 'Journal/2026-07-09.note.json');
  expect(note.meta.title).toBe('Daily summary');
  expect(JSON.stringify(note.blocks)).toContain('milestone shipped');

  // The file really exists on disk where the rules said.
  const raw = await readFile(join(root, 'Journal/2026-07-09.note.json'), 'utf8');
  expect(JSON.parse(raw).version).toBe(1);
});

describe('what protects an unattended capture write (E13 / ADR 0014)', () => {
  it('rejects missing and stale revisions before renaming or replacing an owner edit', async () => {
    const vault = openVault(root);
    const path = 'Risk/note.note.json';
    await importMarkdownAsNote(vault, path, 'original body', { title: 'Risk' });
    const baseHash = await revision(path);
    await expect(call('update_note', { path, content: 'blind' })).rejects.toThrow(/baseHash/);
    await updateNoteBlocks(vault, path, await markdownToBlocks('owner change'));
    await expect(
      call('update_note', { path, baseHash, title: 'Changed', tags: ['bad'], content: 'stale' }),
    ).rejects.toThrow(/changed on disk/);
    expect(await call('read_note', { path })).toContain('owner change');
    expect((await readNote(vault, path)).meta.title).toBe('Risk');
    await expect(call('move_note', { from: path, to: 'Risk/note.md' })).rejects.toThrow(
      /extension/,
    );
    await call('update_note', {
      path,
      baseHash: await revision(path),
      title: 'Merged',
      tags: ['good'],
      content: 'owner change and addition',
    });
    expect(await call('read_note', { path: 'Risk/Merged.note.json' })).toContain(
      'owner change and addition',
    );
  });

  it('leaves a complete, parseable file behind — writes are atomic, never torn', async () => {
    // This is the guarantee that *does* hold (ADR 0002): a concurrent read never sees half a note.
    const vault = openVault(root);
    await importMarkdownAsNote(vault, 'Risk/atomic.note.json', 'before', { title: 'Atomic' });
    await call('update_note', {
      baseHash: await revision('Risk/atomic.note.json'),
      path: 'Risk/atomic.note.json',
      content: 'after',
    });
    const raw = await readFile(join(root, 'Risk/atomic.note.json'), 'utf8');
    expect(() => JSON.parse(raw)).not.toThrow();
    expect(JSON.parse(raw).version).toBe(1);
  });

  it('sends a deleted note to trash, so a wrong capture-driven delete is recoverable', async () => {
    await call('create_note', { path: 'Risk/doomed.note.json', content: 'delete me' });
    await call('trash_note', { path: 'Risk/doomed.note.json' });
    const vault = openVault(root);
    await expect(readNote(vault, 'Risk/doomed.note.json')).rejects.toThrow();
    // Recoverable: it is in the vault trash, not gone.
    const trashed = await listTrashedNames(root);
    expect(trashed.some((n) => n.includes('doomed'))).toBe(true);
  });
});

it('reports tool errors without crashing (e.g. move onto an existing note)', async () => {
  await expect(
    call('move_note', {
      from: 'Journal/2026-07-09.note.json',
      to: 'Projects/alpha/index.note.json',
    }),
  ).rejects.toThrow(/exists/i);
  // The server is still alive afterwards.
  expect(await call('list_tree')).toContain('Journal');
});

it('prepares a scoped collection deep link without reading a source', async () => {
  expect(
    JSON.parse(await call('setup_collection', { kind: 'linked', source: 'outlook' })).url,
  ).toBe('secondbrain://collections/outlook/linked');
});
