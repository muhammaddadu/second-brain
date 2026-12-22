import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  memoryInbox,
  proposeLesson,
  recallLessons,
  reviewLesson,
  setMemoryProject,
} from './agent-memory.js';
import { AGENT_MEMORY_FILE } from './paths.js';
import { openVault, type Vault } from './vault.js';

let vault: Vault;
let dir: string;
let project: string;
const proposal = {
  title: 'SQLite pooling',
  lesson: 'Avoid sharing a SQLite cursor.',
  evidence: 'Private test output',
  source: 'review-112',
};
const query = 'sqlite pooling';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'brain-memory-'));
  project = join(dir, 'client');
  vault = openVault(join(dir, 'vault'));
  await mkdir(vault.root);
  await mkdir(project);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function first() {
  const item = (await memoryInbox(vault))[0]?.lessons[0];
  if (!item) throw new Error('Missing proposal');
  return item;
}

it('isolates 20 projects across submissions, replay and scoped recall', async () => {
  const sessions = Array.from({ length: 20 }, (_, i) => join(dir, `client-${i}`));
  for (const [i, cwd] of sessions.entries()) {
    await mkdir(cwd);
    const root = await setMemoryProject(vault, cwd, true);
    const input = { ...proposal, lesson: `Set SQLite pooling size to ${i}` };
    const { id } = await proposeLesson(vault, cwd, input);
    expect(await recallLessons(vault, cwd, query)).toEqual([]);
    const item = (await memoryInbox(vault))[i]?.lessons[0];
    if (!item) throw new Error('Missing lesson');
    await reviewLesson(vault, root, {
      id,
      revision: item.revision,
      status: i % 2 ? 'approved' : 'rejected',
    });
    expect(
      await proposeLesson(vault, cwd, { ...input, lesson: `  ${input.lesson.toUpperCase()}` }),
    ).toEqual({ id, created: false });
  }
  for (const [i, cwd] of sessions.entries()) {
    const found = await recallLessons(vault, cwd, query);
    expect(found.map((n) => n.excerpt)).toEqual(i % 2 ? [`Set SQLite pooling size to ${i}`] : []);
    expect(JSON.stringify(found)).not.toMatch(/Private|review-112/);
  }
  expect((await memoryInbox(vault)).flatMap((p) => p.lessons)).toHaveLength(20);
});

it('requires consent, respects nested Git boundaries and keeps history across pauses', async () => {
  await expect(proposeLesson(vault, project, proposal)).rejects.toThrow(/off/);
  const root = await setMemoryProject(vault, project, true);
  const child = join(project, 'nested');
  await mkdir(child);
  await expect(proposeLesson(vault, child, { ...proposal, evidence: ' ' })).rejects.toThrow(
    /evidence/,
  );
  await proposeLesson(vault, child, proposal);
  const item = await first();
  await reviewLesson(vault, root, {
    ...item,
    status: 'approved',
    lesson: 'Use a separate SQLite cursor.',
  });
  expect((await recallLessons(vault, child, query))[0]?.excerpt).toBe(
    'Use a separate SQLite cursor.',
  );
  for (const cwd of [dir, undefined, '.'])
    expect(await recallLessons(vault, cwd, query)).toEqual([]);
  await writeFile(join(child, '.git'), 'gitdir: worktree');
  expect(await recallLessons(vault, child, query)).toEqual([]);
  await setMemoryProject(vault, root, false);
  expect(await recallLessons(vault, root, query)).toEqual([]);
  await expect(proposeLesson(vault, root, proposal)).rejects.toThrow(/off/);
  await setMemoryProject(vault, root, true);
  expect(await recallLessons(vault, root, query)).toHaveLength(1);
});

it('serializes concurrent writers, rejects stale reviews and retains the original across retirement', async () => {
  const root = await setMemoryProject(vault, project, true);
  const results = await Promise.all([1, 2, 3].map(() => proposeLesson(vault, project, proposal)));
  expect(results.filter((r) => r.created)).toHaveLength(1);
  const pending = await first();
  await expect(reviewLesson(vault, root, { ...pending, status: 'retired' })).rejects.toThrow(
    /Invalid/,
  );
  await reviewLesson(vault, root, { ...pending, status: 'approved', lesson: 'Corrected.' });
  await expect(reviewLesson(vault, root, { ...pending, status: 'rejected' })).rejects.toThrow(
    /changed/,
  );
  await reviewLesson(vault, root, { ...(await first()), status: 'retired' });
  expect(await recallLessons(vault, project, query)).toEqual([]);
  await reviewLesson(vault, root, { ...(await first()), status: 'pending' });
  expect(await first()).toMatchObject({ ...proposal, text: 'Corrected.', status: 'pending' });
  expect((await first()).decisions).toHaveLength(3);
});

it('preserves malformed or unknown data', async () => {
  const file = join(vault.root, AGENT_MEMORY_FILE);
  for (const raw of ['{', '{"version":2,"projects":[]}', '{"version":1,"projects":[{}]}']) {
    await writeFile(file, raw);
    await expect(setMemoryProject(vault, project, true)).rejects.toThrow(/Cannot read/);
    expect(await readFile(file, 'utf8')).toBe(raw);
  }
});

it.skipIf(process.platform === 'win32')(
  'rejects symlinked storage and resolves directory aliases',
  async () => {
    const root = await setMemoryProject(vault, project, true);
    const alias = join(dir, 'alias');
    await symlink(project, alias);
    expect(await setMemoryProject(vault, alias, true)).toBe(root);
    expect(await memoryInbox(vault)).toHaveLength(1);
    const file = join(vault.root, AGENT_MEMORY_FILE);
    await rm(file);
    await symlink(join(dir, 'private'), file);
    await expect(memoryInbox(vault)).rejects.toThrow(/regular file/);
  },
);

it('excludes new memory from Git inside a repository, preserving existing ignore entries', async () => {
  await mkdir(join(dir, '.git'));
  const ignore = join(vault.root, '.gitignore');
  await writeFile(ignore, 'temp/');
  await setMemoryProject(vault, project, true);
  await setMemoryProject(vault, project, true);
  expect(await readFile(ignore, 'utf8')).toBe(`temp/\n/${AGENT_MEMORY_FILE}\n`);
});

it('does not resume a new directory or fall back to a parent project when paused', async () => {
  const child = join(project, 'child');
  await mkdir(child);
  const parent = await setMemoryProject(vault, project, true);
  await expect(setMemoryProject(vault, child, true, { existingOnly: true })).rejects.toThrow(
    'Unknown project',
  );
  await proposeLesson(vault, parent, proposal);
  await reviewLesson(vault, parent, { ...(await first()), status: 'approved' });
  const canonical = await setMemoryProject(vault, child, true);
  await setMemoryProject(vault, canonical, false);
  expect(await recallLessons(vault, child, query)).toEqual([]);
});

it('drops whole lessons when the prompt budget is full', async () => {
  const root = await setMemoryProject(vault, project, true);
  for (const value of ['a', 'b', 'c']) {
    await proposeLesson(vault, project, { ...proposal, lesson: value.repeat(900) });
    await reviewLesson(vault, root, { ...(await first()), status: 'approved' });
  }
  const result = await recallLessons(vault, project, query);
  expect(result.map((r) => r.excerpt)).toEqual(['c'.repeat(900)]);
});
