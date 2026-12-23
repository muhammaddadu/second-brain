import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initVault, openVault, readNote, setMemoryProject } from '@brain/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Io, run } from './run.js';

/** Capture CLI output for assertions; empty env so no BRAIN_EMBED (keyword-only search). */
function capture(): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { env: {}, out: (l) => out.push(l), err: (l) => err.push(l) }, out, err };
}

describe('brain CLI (in-process)', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'brain-cli-'));
    await initVault(root);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function brain(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
    const c = capture();
    const code = await run([...argv, '--vault', root], c.io);
    return { code, out: c.out, err: c.err };
  }

  it('offers agents only proposal and approved recall for enabled projects', async () => {
    await setMemoryProject(openVault(root), root, true);
    const project = ['--project', root];
    const result = await brain(
      'memory',
      'propose',
      ...project,
      '--title',
      'Orchid routing',
      '--lesson',
      'Prefer endpoint aliases.',
      '--evidence',
      'unit test',
      '--source',
      'review',
    );
    expect(result.code).toBe(0);
    expect(result.out[0]).toContain('"created":true');
    expect((await brain('memory', 'approve', ...project)).code).toBe(1);
    expect((await brain('memory', 'recall', ...project, '--query', 'orchid routing')).out).toEqual([
      '[]',
    ]);
  });

  it('prepares owner setup and refuses an unscoped host trigger', async () => {
    const link = await brain('collections', 'setup', '--source', 'whatsapp', '--kind', 'people');
    expect(link.out[0]).toContain('secondbrain://collections/whatsapp/people');
    expect((await brain('collections', 'run', '--id', '../outside')).code).toBe(1);
  });

  it('errors clearly without a vault', async () => {
    const c = capture();
    const code = await run(['tree'], c.io); // no --vault, empty env
    expect(code).toBe(1);
    expect(c.err.join('\n')).toMatch(/vault/i);
  });

  it('create → search finds it → update → read reflects the update', async () => {
    const created = await brain(
      'create',
      'Notes/Ocean.note.json',
      '--title',
      'Ocean',
      '--tags',
      'nature',
      '--content',
      'The deep blue sea and tides.',
    );
    expect(created.code).toBe(0);

    const search = await brain('search', 'tides');
    expect(search.code).toBe(0);
    expect(search.out.join('\n')).toContain('Notes/Ocean.note.json');

    const updated = await brain(
      'update',
      'Notes/Ocean.note.json',
      '--base-hash',
      JSON.parse((await brain('read', 'Notes/Ocean.note.json', '--json')).out.join('')).baseHash,
      '--content',
      'Rewritten: mountains and peaks.',
    );
    expect(updated.code).toBe(0);

    const read = await brain('read', 'Notes/Ocean.note.json');
    expect(read.out.join('\n')).toContain('mountains and peaks');
    // The old text is gone from the file.
    const note = await readNote(openVault(root), 'Notes/Ocean.note.json');
    expect(JSON.stringify(note.blocks)).not.toContain('deep blue sea');
    expect(note.meta.title).toBe('Ocean'); // metadata preserved across a content update
  });

  it('refuses missing and stale revisions before changing any fields or moving bytes', async () => {
    const path = 'Test.md';
    await brain('create', path, '--content', 'before');
    const { baseHash } = JSON.parse((await brain('read', path, '--json')).out.join(''));
    expect((await brain('update', path, '--title', 'Missing')).code).toBe(1);
    await writeFile(join(root, path), 'owner');
    const edit = await brain(
      'update',
      path,
      '--base-hash',
      baseHash,
      '--title',
      'Renamed',
      '--tags',
      'stale',
      '--content',
      'changed',
    );
    expect(edit.err.join('')).toMatch(/changed on disk/);
    expect((await brain('tag', path, '--set', 'stale', '--base-hash', baseHash)).code).toBe(1);
    expect((await brain('move', path, 'Test.note.json')).code).toBe(1);
    expect(await readFile(join(root, path), 'utf8')).toBe('owner');
  });

  it('recall walks shared-tag neighbours as JSON', async () => {
    await brain('create', 'a.note.json', '--title', 'A', '--tags', 'ocean', '--content', 'alpha');
    await brain('create', 'b.note.json', '--title', 'B', '--tags', 'ocean', '--content', 'beta');
    await brain('create', 'c.note.json', '--title', 'C', '--tags', 'land', '--content', 'gamma');
    // Index must see tags (create already wrote files; recall syncs).
    const recalled = await brain('recall', 'a.note.json', '--hops', '1', '--json');
    expect(recalled.code).toBe(0);
    const parsed = JSON.parse(recalled.out.join('\n')) as {
      hits: Array<{ path: string; distance: number }>;
    };
    expect(parsed.hits.map((h) => h.path)).toEqual(['b.note.json']);
    expect(parsed.hits[0]?.distance).toBe(1);
  });

  it('json output is parseable for read and tree', async () => {
    await brain('create', 'a.note.json', '--title', 'A', '--content', 'hello');
    const read = await brain('read', 'a.note.json', '--json');
    const parsed = JSON.parse(read.out.join('\n'));
    expect(parsed.meta.title).toBe('A');
    expect(parsed.version).toBe(1);

    const tree = await brain('tree', '--json');
    const nodes = JSON.parse(tree.out.join('\n'));
    // Tree node names are filenames (without the extension), not titles.
    expect(nodes.some((n: { name: string }) => n.name === 'a')).toBe(true);
  });

  it('creates a note without an extension, using the vault format', async () => {
    const created = await brain('create', 'Notes/Bare', '--title', 'Bare');
    expect(created.code).toBe(0);
    expect(created.out.join('\n')).toContain('Notes/Bare.note.json');
  });

  it('tags: add and remove, then trash', async () => {
    await brain('create', 'n.note.json', '--title', 'N', '--tags', 'x,y');
    const added = await brain('tag', 'n.note.json', '--add', 'z', '--remove', 'x', '--json');
    expect(JSON.parse(added.out.join('\n')).tags.sort()).toEqual(['y', 'z']);

    const trashed = await brain('trash', 'n.note.json');
    expect(trashed.code).toBe(0);
    const tree = await brain('tree', '--json');
    expect(JSON.parse(tree.out.join('\n')).some((n: { name: string }) => n.name === 'N')).toBe(
      false,
    );
  });
});

describe('brain CLI — note formats (E12 / ADR 0013)', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'brain-cli-fmt-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function brain(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
    const c = capture();
    const code = await run([...argv, '--vault', root], c.io);
    return { code, out: c.out, err: c.err };
  }

  it('init --format markdown makes a Markdown vault whose notes are .md', async () => {
    const init = await brain('init', '--format', 'markdown');
    expect(init.code).toBe(0);
    expect(init.out.join('\n')).toContain('markdown');

    const created = await brain('create', 'Notes/Ocean', '--title', 'Ocean', '--content', 'Tides.');
    expect(created.out.join('\n')).toContain('Notes/Ocean.md');

    const raw = await readFile(join(root, 'Notes/Ocean.md'), 'utf8');
    expect(raw.startsWith('---\n')).toBe(true);
    expect(raw).toContain('title: Ocean');
    expect(raw).toContain('Tides.');

    // …and the rest of the CLI works on it unchanged.
    expect((await brain('search', 'Tides')).out.join('\n')).toContain('Notes/Ocean.md');
    expect((await brain('read', 'Notes/Ocean.md')).out.join('\n')).toContain('Tides.');
  });

  it('init rejects an unknown format', async () => {
    const init = await brain('init', '--format', 'yaml');
    expect(init.code).toBe(1);
    expect(init.err.join('\n')).toMatch(/--format must be one of/);
  });

  it('init detects an existing Markdown folder', async () => {
    await mkdir(join(root, 'Notes'), { recursive: true });
    await writeFile(join(root, 'Notes/Existing.md'), '# Existing\n\nHello.\n', 'utf8');
    expect((await brain('init')).out.join('\n')).toContain('markdown');
    expect((await brain('read', 'Notes/Existing.md')).out.join('\n')).toContain('Hello.');
  });

  it('tells you to init when the folder is not a vault', async () => {
    const tree = await brain('tree');
    expect(tree.code).toBe(1);
    expect(tree.err.join('\n')).toMatch(/brain init/);
  });

  it('convert rewrites one note, and --all converts the vault', async () => {
    await brain('init', '--format', 'json');
    await brain('create', 'a', '--title', 'A', '--content', 'alpha');
    await brain('create', 'b', '--title', 'B', '--content', 'beta');

    const one = await brain('convert', 'a.note.json', '--to', 'markdown');
    expect(one.code).toBe(0);
    expect(one.out.join('\n')).toContain('a.note.json → a.md');
    expect(await readFile(join(root, 'a.md'), 'utf8')).toContain('title: A');

    const all = await brain('convert', '--all', '--to', 'markdown');
    expect(all.code).toBe(0);
    expect(all.out.join('\n')).toMatch(/Converted 1 note\(s\) to markdown/);
    // The vault default followed the conversion.
    const created = await brain('create', 'c', '--title', 'C');
    expect(created.out.join('\n')).toContain('c.md');
  });

  it('convert requires a valid --to', async () => {
    await brain('init');
    const bad = await brain('convert', '--all', '--to', 'xml');
    expect(bad.code).toBe(1);
    expect(bad.err.join('\n')).toMatch(/--to must be one of/);
  });
});
