/**
 * Markdown-powered vaults end to end through the *same* core API as JSON vaults (E12 / ADR 0013):
 * opening a foreign `.md` folder, the full note lifecycle, mixed-format vaults, detection, the
 * git-ignore courtesy, and format conversion.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { convertNote, convertVault } from './convert.js';
import { getTags } from './envelope.js';
import { InvalidPathError, NoteExistsError } from './errors.js';
import { exportVaultToMarkdown } from './import-export.js';
import { collectVaultLinks } from './links.js';
import { markdownToBlocks } from './markdown.js';
import {
  createFixtureVault,
  createMarkdownFixtureVault,
  FIXTURE_TIMESTAMP,
  type FixtureVault,
} from './test-support/fixture-vault.js';
import { collectNotePaths, listTree } from './tree.js';
import {
  createNote,
  createNoteWithUniqueName,
  hashNote,
  moveNote,
  readNote,
  renameNote,
  setNoteTitle,
  trashNote,
  updateNoteBlocksGuarded,
  updateNoteTags,
  type Vault,
  writeNote,
} from './vault.js';
import {
  detectVaultFormat,
  ensureBrainGitignored,
  initVault,
  loadVault,
  readVaultMarker,
  setDefaultNoteFormat,
} from './vault-init.js';

const clock = () => FIXTURE_TIMESTAMP;

async function exists(absPath: string): Promise<boolean> {
  try {
    await readFile(absPath);
    return true;
  } catch {
    return false;
  }
}

describe('opening an existing Markdown folder', () => {
  let fixture: FixtureVault;
  let vault: Vault;

  beforeEach(async () => {
    fixture = await createMarkdownFixtureVault();
    await initVault(fixture.root, { now: clock });
    vault = await loadVault(fixture.root, { now: clock });
  });
  afterEach(() => fixture.cleanup());

  it('detects Markdown and records it as the default for new notes', async () => {
    expect(vault.defaultFormat).toBe('markdown');
    expect((await readVaultMarker(fixture.root))?.defaultNoteFormat).toBe('markdown');
  });

  it('lists every .md note in the tree, with its format', async () => {
    const paths = collectNotePaths(await listTree(fixture.root));
    expect(paths).toContain('Journal/2026-07-08.md');
    expect(paths).toContain('Notes/Plain Note.md');
    const journal = (await listTree(fixture.root)).find((n) => n.name === 'Journal');
    expect(journal?.children?.[0]?.format).toBe('markdown');
  });

  it('reads a note with frontmatter, and one without', async () => {
    const withHeader = await readNote(vault, 'Journal/2026-07-08.md');
    expect(withHeader.meta.title).toBe('Tuesday');
    expect(getTags(withHeader)).toEqual(['journal']);

    const bare = await readNote(vault, 'Notes/Plain Note.md');
    expect(bare.meta.title).toBeUndefined();
    expect(JSON.stringify(bare.blocks)).toContain('Just Markdown');
  });

  it('creates new notes as .md', async () => {
    const path = await createNoteWithUniqueName(vault, 'Notes', 'Fresh');
    expect(path).toBe('Notes/Fresh.md');
    expect(await exists(join(fixture.root, path))).toBe(true);
  });

  it('edits a note and keeps it a .md file with intact frontmatter', async () => {
    const path = 'Journal/2026-07-08.md';
    const note = await readNote(vault, path);
    await writeNote(vault, path, { ...note, blocks: await markdownToBlocks('Edited body.') });

    const text = await readFile(join(fixture.root, path), 'utf8');
    expect(text.startsWith('---\n')).toBe(true);
    expect(text).toContain('title: Tuesday');
    expect(text).toContain('Edited body.');
    expect(await readNote(vault, path)).toMatchObject({ meta: { title: 'Tuesday' } });
  });

  it('preserves another tool’s unknown frontmatter keys across an edit', async () => {
    const path = 'Notes/Foreign.md';
    await updateNoteTags(vault, path, ['gamma']);
    const text = await readFile(join(fixture.root, path), 'utf8');
    expect(text).toContain('aliases:');
    expect(text).toContain('Old Name');
    expect(getTags(await readNote(vault, path))).toEqual(['gamma']);
  });

  it('runs the rest of the lifecycle: rename, title-rename, move, trash', async () => {
    const renamed = await renameNote(vault, 'Notes/Plain Note.md', 'Renamed.md');
    expect(renamed).toBe('Notes/Renamed.md');

    const titled = await setNoteTitle(vault, renamed, 'Given A Title');
    expect(titled.path).toBe('Notes/Given A Title.md');

    await mkdir(join(fixture.root, 'Archive'), { recursive: true });
    await moveNote(vault, titled.path, 'Archive/Given A Title.md');
    expect(await exists(join(fixture.root, 'Archive/Given A Title.md'))).toBe(true);

    const trashed = await trashNote(vault, 'Archive/Given A Title.md');
    expect(trashed).toContain('.brain/trash/');
    expect(await exists(join(fixture.root, 'Archive/Given A Title.md'))).toBe(false);
  });

  it('refuses to change format via rename (that is what convert is for)', async () => {
    await expect(
      renameNote(vault, 'Notes/Plain Note.md', 'Plain Note.note.json'),
    ).rejects.toBeInstanceOf(InvalidPathError);
  });

  it('guards concurrent writes the same way as JSON notes', async () => {
    const path = 'Journal/2026-07-08.md';
    const stale = await hashNote(vault, path);
    const blocks = await markdownToBlocks('First write.');
    await updateNoteBlocksGuarded(vault, path, blocks, stale);
    await expect(updateNoteBlocksGuarded(vault, path, blocks, stale)).rejects.toThrow(
      /changed on disk/,
    );
  });

  it('never treats RULES.md or AGENTS.md as notes', async () => {
    await writeFile(join(fixture.root, 'RULES.md'), '# Rules\n', 'utf8');
    await writeFile(join(fixture.root, 'AGENTS.md'), '# Guide\n', 'utf8');
    const paths = collectNotePaths(await listTree(fixture.root));
    expect(paths).not.toContain('RULES.md');
    expect(paths).not.toContain('AGENTS.md');
    await expect(readNote(vault, 'RULES.md')).rejects.toBeInstanceOf(InvalidPathError);
  });

  it('never reads or writes inside .git (or any ignored directory)', async () => {
    // The tree hides these, but hiding is not enough: a caller can name one directly, and a stray
    // write inside .git can corrupt the owner's repository.
    await mkdir(join(fixture.root, '.git', 'hooks'), { recursive: true });
    await writeFile(join(fixture.root, '.git', 'hooks', 'notes.md'), '# inside git\n', 'utf8');

    for (const path of [
      '.git/hooks/notes.md',
      '.git/planted.md',
      'node_modules/pkg/README.md',
      '.obsidian/notes.md',
    ]) {
      await expect(readNote(vault, path)).rejects.toBeInstanceOf(InvalidPathError);
      await expect(createNote(vault, path, { title: 'nope' })).rejects.toBeInstanceOf(
        InvalidPathError,
      );
    }
    // The pre-existing file is untouched and invisible.
    expect(await readFile(join(fixture.root, '.git', 'hooks', 'notes.md'), 'utf8')).toBe(
      '# inside git\n',
    );
    expect(collectNotePaths(await listTree(fixture.root))).not.toContain('.git/hooks/notes.md');
  });

  it('resolves wikilinks from a .md note to any format', async () => {
    // The Markdown fixture links to [[Alpha]]; add that note as JSON in the same vault.
    await mkdir(join(fixture.root, 'Projects'), { recursive: true });
    await writeFile(
      join(fixture.root, 'Projects/Alpha.note.json'),
      `{\n  "version": 1,\n  "meta": {\n    "title": "Alpha"\n  },\n  "blocks": []\n}\n`,
      'utf8',
    );
    const { links, unresolved } = await collectVaultLinks(vault);
    expect(unresolved).toEqual([]);
    expect(links).toEqual([{ from: 'Journal/2026-07-08.md', to: 'Projects/Alpha.note.json' }]);
  });

  it('exports to Markdown without double-converting', async () => {
    const dest = await mkdtemp(join(tmpdir(), 'brain-export-'));
    try {
      const written = await exportVaultToMarkdown(vault, dest);
      expect(written).toContain('Journal/2026-07-08.md');
      expect(await readFile(join(dest, 'Notes/Plain Note.md'), 'utf8')).toContain(
        'Just Markdown, no header.',
      );
    } finally {
      await rm(dest, { recursive: true, force: true });
    }
  });
});

describe('detectVaultFormat', () => {
  it('infers markdown for a folder of .md notes', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      expect(await detectVaultFormat(fixture.root)).toBe('markdown');
    } finally {
      await fixture.cleanup();
    }
  });

  it('infers json for a JSON vault, an empty folder, and a mixed folder', async () => {
    const jsonFixture = await createFixtureVault();
    const empty = await mkdtemp(join(tmpdir(), 'brain-empty-'));
    try {
      expect(await detectVaultFormat(jsonFixture.root)).toBe('json');
      expect(await detectVaultFormat(empty)).toBe('json');
      await writeFile(join(jsonFixture.root, 'Stray.md'), '# Stray\n', 'utf8');
      expect(await detectVaultFormat(jsonFixture.root)).toBe('json');
    } finally {
      await jsonFixture.cleanup();
      await rm(empty, { recursive: true, force: true });
    }
  });

  it('ignores RULES.md so a JSON vault is never mistaken for Markdown', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'brain-rules-only-'));
    try {
      await writeFile(join(dir, 'RULES.md'), '# Rules\n', 'utf8');
      expect(await detectVaultFormat(dir)).toBe('json');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('leaves an existing vault’s recorded format alone on re-init', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      await initVault(fixture.root, { now: clock, defaultFormat: 'json' });
      // Re-init must not flip the recorded default, even with a different hint.
      const marker = await initVault(fixture.root, { now: clock, defaultFormat: 'markdown' });
      expect(marker.defaultNoteFormat).toBe('json');
    } finally {
      await fixture.cleanup();
    }
  });

  it('setDefaultNoteFormat changes only the default, not existing notes', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      await initVault(fixture.root, { now: clock });
      await setDefaultNoteFormat(fixture.root, 'json', clock);
      const vault = await loadVault(fixture.root, { now: clock });
      expect(vault.defaultFormat).toBe('json');
      expect(await createNoteWithUniqueName(vault, 'Notes', 'New')).toBe('Notes/New.note.json');
      // The pre-existing Markdown note still reads as Markdown.
      expect((await readNote(vault, 'Journal/2026-07-08.md')).meta.title).toBe('Tuesday');
    } finally {
      await fixture.cleanup();
    }
  });
});

describe('ensureBrainGitignored', () => {
  it('does nothing when the folder is not a git repo', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      expect(await ensureBrainGitignored(fixture.root)).toBe(false);
      expect(await exists(join(fixture.root, '.gitignore'))).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('creates a .gitignore in a git repo', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      await mkdir(join(fixture.root, '.git'), { recursive: true });
      expect(await ensureBrainGitignored(fixture.root)).toBe(true);
      expect(await readFile(join(fixture.root, '.gitignore'), 'utf8')).toContain('.brain/');
    } finally {
      await fixture.cleanup();
    }
  });

  it('appends to an existing .gitignore without clobbering it, and is idempotent', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      await mkdir(join(fixture.root, '.git'), { recursive: true });
      await writeFile(join(fixture.root, '.gitignore'), 'node_modules\n', 'utf8');
      expect(await ensureBrainGitignored(fixture.root)).toBe(true);
      const text = await readFile(join(fixture.root, '.gitignore'), 'utf8');
      expect(text).toContain('node_modules\n');
      expect(text).toContain('.brain/\n');
      // Second call adds nothing.
      expect(await ensureBrainGitignored(fixture.root)).toBe(false);
      expect(await readFile(join(fixture.root, '.gitignore'), 'utf8')).toBe(text);
    } finally {
      await fixture.cleanup();
    }
  });

  it('recognises an existing entry written without the trailing slash', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      await mkdir(join(fixture.root, '.git'), { recursive: true });
      await writeFile(join(fixture.root, '.gitignore'), '.brain\n', 'utf8');
      expect(await ensureBrainGitignored(fixture.root)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('is wired into initVault for a git-tracked vault', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      await mkdir(join(fixture.root, '.git'), { recursive: true });
      await initVault(fixture.root, { now: clock });
      expect(await readFile(join(fixture.root, '.gitignore'), 'utf8')).toContain('.brain/');
    } finally {
      await fixture.cleanup();
    }
  });
});

describe('format conversion', () => {
  it('converts one note, trashing the original and keeping metadata', async () => {
    const fixture = await createFixtureVault();
    try {
      await initVault(fixture.root, { now: clock });
      const vault = await loadVault(fixture.root, { now: clock });
      const before = await readNote(vault, 'Projects/alpha/index.note.json');

      const result = await convertNote(vault, 'Projects/alpha/index.note.json', 'markdown');
      expect(result).toMatchObject({ converted: true, to: 'Projects/alpha/index.md' });
      expect(await exists(join(fixture.root, 'Projects/alpha/index.note.json'))).toBe(false);

      const after = await readNote(vault, 'Projects/alpha/index.md');
      expect(after.meta.title).toBe(before.meta.title);
      expect(getTags(after)).toEqual(getTags(before));
      // Conversion is a change of representation, not an edit — timestamps are untouched.
      expect(after.meta.updated).toBe(before.meta.updated);
      expect(JSON.stringify(after.blocks)).toContain('Kickoff.');
    } finally {
      await fixture.cleanup();
    }
  });

  it('no-ops when the note is already in the target format', async () => {
    const fixture = await createMarkdownFixtureVault();
    try {
      await initVault(fixture.root, { now: clock });
      const vault = await loadVault(fixture.root, { now: clock });
      expect(await convertNote(vault, 'Notes/Plain Note.md', 'markdown')).toEqual({
        converted: false,
        path: 'Notes/Plain Note.md',
      });
    } finally {
      await fixture.cleanup();
    }
  });

  it('refuses to overwrite an existing file at the destination', async () => {
    const fixture = await createFixtureVault();
    try {
      await initVault(fixture.root, { now: clock });
      const vault = await loadVault(fixture.root, { now: clock });
      await writeFile(join(fixture.root, 'Projects/alpha/index.md'), '# taken\n', 'utf8');
      await expect(
        convertNote(vault, 'Projects/alpha/index.note.json', 'markdown'),
      ).rejects.toBeInstanceOf(NoteExistsError);
    } finally {
      await fixture.cleanup();
    }
  });

  it('converts a whole vault both ways and records the new default', async () => {
    const fixture = await createFixtureVault();
    try {
      await initVault(fixture.root, { now: clock });
      let vault = await loadVault(fixture.root, { now: clock });

      const toMarkdown = await convertVault(vault, 'markdown');
      expect(toMarkdown.failed).toEqual([]);
      expect(toMarkdown.converted).toHaveLength(2);
      expect((await readVaultMarker(fixture.root))?.defaultNoteFormat).toBe('markdown');

      vault = await loadVault(fixture.root, { now: clock });
      let paths = collectNotePaths(await listTree(fixture.root));
      expect(paths.every((p) => p.endsWith('.md'))).toBe(true);
      expect((await readNote(vault, 'Journal/2026-07-07.md')).meta.title).toBe('Monday');

      // …and back again.
      const toJson = await convertVault(vault, 'json');
      expect(toJson.failed).toEqual([]);
      vault = await loadVault(fixture.root, { now: clock });
      paths = collectNotePaths(await listTree(fixture.root));
      expect(paths.every((p) => p.endsWith('.note.json'))).toBe(true);
      expect((await readNote(vault, 'Journal/2026-07-07.note.json')).meta.title).toBe('Monday');
    } finally {
      await fixture.cleanup();
    }
  });

  it('reports a per-note failure instead of aborting the pass', async () => {
    const fixture = await createFixtureVault();
    try {
      await initVault(fixture.root, { now: clock });
      const vault = await loadVault(fixture.root, { now: clock });
      await writeFile(join(fixture.root, 'Broken.note.json'), '{ not json', 'utf8');
      const result = await convertVault(vault, 'markdown');
      expect(result.failed.map((f) => f.path)).toEqual(['Broken.note.json']);
      expect(result.converted).toHaveLength(2);
    } finally {
      await fixture.cleanup();
    }
  });

  it('reports progress for every note', async () => {
    const fixture = await createFixtureVault();
    try {
      await initVault(fixture.root, { now: clock });
      const vault = await loadVault(fixture.root, { now: clock });
      const seen: number[] = [];
      await convertVault(vault, 'markdown', ({ done, total }) => {
        seen.push(done);
        expect(total).toBe(2);
      });
      expect(seen).toEqual([1, 2]);
    } finally {
      await fixture.cleanup();
    }
  });
});
