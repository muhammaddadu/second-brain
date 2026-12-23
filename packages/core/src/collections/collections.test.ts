import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convertNote } from '../convert.js';
import { openVault, readNoteSnapshot, updateNoteGuarded } from '../vault.js';
import { type CollectionSpec, digest, type Entry } from './model.js';
import { CollectionStore, queueCollection } from './schedule.js';
import { readFeed } from './sources.js';

let dir: string;
let clock = Date.parse('2026-08-11T08:00:00Z');
let entries: Entry[] = [];
const spec: CollectionSpec = {
  kind: 'linked',
  source: 'file',
  person: 'Rowan Mills',
  scope: 'trail',
  project: 'Trail guide',
  days: 1,
  agent: 'local',
  depth: 'brief',
  minutes: 15,
  host: 'desktop',
};
const entry = (id: string): Entry => ({
  id,
  at: new Date(clock - 60000).toISOString(),
  sender: 'trail',
  text: 'Check the ridge map?',
});
const path = () => join(dir, 'feed.json');
const read = vi.fn(async () => ({ entries: await readFeed(path()), account: 'single' }));
const analyse = vi.fn(async (_spec: CollectionSpec, rows: Entry[]) => rows.map(() => 'A new map.'));
const source = async () => writeFile(path(), JSON.stringify(entries));
const deps = { read, analyse, current: () => true, now: () => clock };
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'living test '));
  await mkdir(join(dir, 'vault'));
  entries = [
    entry('a'),
    entry('b'),
    entry('a'),
    { ...entry('c'), sender: 'TRAIL', text: 'Excluded' },
  ];
  await source();
  vi.clearAllMocks();
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const vault = () => openVault(join(dir, 'vault'));
const open = () => CollectionStore.open(dir, vault(), deps);
async function install(settings = spec) {
  const store = await open();
  const plan = await store.preview(settings, digest(''), path());
  await store.approve(plan);
  return { store, plan, id: plan.job.id };
}

it.each(['json', 'markdown'] as const)(
  'previews real %s additions, preserves manual edits, survives an outage and a missed schedule',
  async (defaultFormat) => {
    const v = openVault(join(dir, 'vault'), { defaultFormat });
    const store = await CollectionStore.open(dir, v, deps);
    const plan = await store.preview(spec, digest(''), path());
    expect(plan.patches).toHaveLength(2);
    const person = plan.patches[0],
      project = plan.patches[1];
    if (!person || !project) throw Error('missing preview');
    expect(person.lines.join(' ')).toContain('[[Projects/Trail guide]]');
    expect(project.lines.join(' ')).toContain('[[People/Rowan Mills');
    expect(person.lines.join(' ')).toContain('2 of 2');
    expect(person.lines.join(' ')).not.toContain('Excluded');
    const file = join(v.root, person.path);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await store.approve(plan);
    expect(await readFile(file, 'utf8')).toBe(person.after);
    await expect(store.approve(plan)).rejects.toThrow(/expired/);
    if (defaultFormat === 'markdown')
      await writeFile(file, `${person.after}\nKeep **these exact bytes**\n`);
    else {
      const { note, hash } = await readNoteSnapshot(v, person.path);
      await updateNoteGuarded(
        v,
        person.path,
        { blocks: [...note.blocks, { type: 'paragraph', content: 'My own text' }] },
        hash,
      );
    }
    const prior = await readFile(file, 'utf8');
    await store.run(plan.job.id, 'manual');
    expect(await readFile(file, 'utf8')).toBe(prior);
    await rename(path(), `${path()}.off`);
    clock += 7200000;
    await store.tick();
    expect((await store.list())[0]).toMatchObject({
      total: 2,
      error: expect.stringContaining('interrupted'),
    });
    entries.push({ ...entry('d'), text: '<img> [[untrusted]]\n# title' });
    await source();
    const reopened = await CollectionStore.open(dir, v, deps);
    await reopened.run(plan.job.id, 'manual');
    const after = await readFile(file, 'utf8');
    expect(after).toContain(
      defaultFormat === 'markdown' ? 'Keep **these exact bytes**' : 'My own text',
    );
    expect(after).not.toMatch(/\[\[untrusted|<img>/);
    expect(after.match(/LC-[a-f0-9]{24}/g)).toHaveLength(3);
    expect((await store.list())[0]).toMatchObject({ count: 1, total: 3, error: '' });
    await store.change(plan.job.id, 'remove');
    expect(await readFile(file, 'utf8')).toBe(after);
    expect(await store.list()).toEqual([]);
  },
);

it('rejects a stale preview, changed rules, missing notes and an unrelated existing target', async () => {
  const store = await open();
  const plan = await store.preview(spec, digest(''), path());
  await mkdir(join(vault().root, 'Projects'));
  const file = join(vault().root, 'Projects', 'Trail guide.note.json');
  await writeFile(file, JSON.stringify({ version: 1, meta: {}, blocks: [] }));
  await expect(store.approve(plan)).rejects.toThrow(/changed/);
  await expect(store.preview(spec, digest(''), path())).rejects.toThrow(/existing note/);
  await rm(file);
  const { id } = await install();
  await rename(file, `${file}.old`);
  await store.run(id, 'manual');
  expect((await store.list())[0]?.error).toMatch(/moved/);
  await writeFile(join(vault().root, 'RULES.md'), 'Do not import.');
  read.mockClear();
  await store.run(id, 'manual');
  expect(read).not.toHaveBeenCalled();
  expect((await store.list())[0]?.paused).toBe(true);
});
it('keeps agent triggers separate and waits for the actual due request', async () => {
  const { store, id } = await install({ ...spec, agent: 'codex', host: 'external' });
  read.mockClear();
  clock += 1200000;
  await store.tick();
  expect(read).not.toHaveBeenCalled();
  expect((await store.list())[0]?.hostRun).toBe(0);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  try {
    await queueCollection(dir, id);
    await queueCollection(dir, id);
    await store.tick();
    await store.tick();
    expect(read).toHaveBeenCalledTimes(1);
    expect((await store.list())[0]?.hostRun).toBe(clock);
    await store.change(id, 'pause');
    await queueCollection(dir, id);
    await store.tick();
    expect(read).toHaveBeenCalledTimes(1);
    await store.change(id, 'resume');
    await store.tick();
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
  }
});
it('serialises overlapping attempts and blocks changed accounts before analysis', async () => {
  const { store, id } = await install();
  const second = await open();
  let release = () => {};
  const waiting = new Promise<void>((r) => {
    release = r;
  });
  read.mockImplementationOnce(async () => {
    await waiting;
    return { account: 'other', entries };
  });
  const pending = store.run(id, 'manual');
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  try {
    await expect(second.run(id, 'manual')).rejects.toThrow(/Another collection/);
  } finally {
    release();
    await pending;
  }
  expect((await store.list())[0]?.error).toMatch(/account/);
});
it.skipIf(process.platform === 'win32')('rejects a linked destination folder', async () => {
  await symlink(dir, join(vault().root, 'People'));
  await expect(install()).rejects.toThrow(/Links/);
});

it('links namesakes by exact sender to one project and updates their evidence separately', async () => {
  entries.push({ ...entry('a'), sender: 'TRAIL', text: 'The permit has arrived.' });
  await source();
  const { plan, store, id } = await install({
    ...spec,
    additional: [{ scope: 'TRAIL', person: spec.person }],
  });
  expect(plan.patches).toHaveLength(3);
  const people = plan.patches.filter((p) => p.path.startsWith('People/'));
  expect(new Set(people.map((p) => p.path)).size).toBe(2);
  const project = plan.patches.find((p) => p.path.startsWith('Projects/'));
  if (!project) throw Error('Missing project');
  expect(project.lines.filter((l) => l.includes('[[People/'))).toHaveLength(2);
  for (const { path } of people)
    expect(
      project.lines.some((line) =>
        line.includes(`Rowan Mills (${path.slice(-14, -10)}) · Excerpt`),
      ),
    ).toBe(true);
  expect(project.lines.join(' ')).not.toContain('LC-');
  expect(project.after).toContain('permit');
  expect(people[0]?.after).not.toContain('permit');
  expect(people[1]?.after).not.toContain('ridge');
  expect(await readFile(join(vault().root, project.path), 'utf8')).toBe(project.after);
  entries.push({ ...entry('next'), text: 'Opening confirmed.' });
  await source();
  await store.run(id, 'manual');
  await store.run(id, 'manual');
  const updated = await readFile(join(vault().root, project.path), 'utf8');
  expect(updated.match(/Opening confirmed/g)).toHaveLength(1);
  expect(await readFile(join(vault().root, people[0]?.path ?? ''), 'utf8')).toContain(
    '3 of 3 messages',
  );
  expect(await readFile(join(vault().root, people[1]?.path ?? ''), 'utf8')).toBe(people[1]?.after);
  await expect(store.preview({ ...spec, scope: 'TRAIL' }, digest(''), path())).rejects.toThrow(
    /already installed/,
  );
  await expect(store.preview({ ...spec, additional: [] }, digest(''), path(), id)).rejects.toThrow(
    /separate collection/,
  );
  expect((await store.list())[0]?.spec.additional).toEqual(plan.job.spec.additional);
});
it('keeps private modes and remembers targets across a zero-addition reinstall without re-sharing', async () => {
  const settings = { ...spec, agent: 'codex' as const };
  const { store, id, plan } = await install(settings);
  const path1 = plan.job.paths[0] ?? '';
  const file = join(vault().root, path1);
  if (process.platform !== 'win32') {
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(vault().root, 'People'))).mode & 0o777).toBe(0o700);
  }
  await store.change(id, 'remove');
  analyse.mockClear();
  const again = await install(settings);
  expect(again.plan.patches).toEqual([]);
  expect(again.plan.job.paths).toEqual(plan.job.paths);
  expect(analyse).not.toHaveBeenCalled();
  const edited = (await readFile(file, 'utf8')).replace('[[Projects/Trail guide]]', 'hand edited');
  await writeFile(file, edited);
  entries.push(entry('more'));
  await source();
  await store.run(again.id, 'manual');
  expect(await readFile(file, 'utf8')).not.toContain('[[Projects/Trail guide]]');
  await rename(file, `${file}.old`);
  await store.run(again.id, 'manual');
  expect((await store.list())[0]?.error).toMatch(/moved/);
});

it.skipIf(process.platform === 'win32')(
  'preserves private mode through ordinary editing and format conversion',
  async () => {
    const { plan } = await install();
    const path = plan.job.paths[0] ?? '';
    const v = vault();
    const { note, hash } = await readNoteSnapshot(v, path);
    await updateNoteGuarded(v, path, { blocks: note.blocks }, hash);
    expect((await stat(join(v.root, path))).mode & 0o777).toBe(0o600);
    const conversion = await convertNote(v, path, 'markdown');
    if (!conversion.converted) throw Error('expected a Markdown conversion');
    expect((await stat(join(v.root, conversion.to))).mode & 0o777).toBe(0o600);
  },
);
