import { writeFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getTags, parseNote, serializeNote, setTags } from './envelope.js';
import { InvalidPathError, NoteConflictError, NoteExistsError } from './errors.js';
import { BRAIN_DIR, TRASH_DIRNAME } from './paths.js';
import {
  createFixtureVault,
  FIXTURE_TIMESTAMP,
  type FixtureVault,
} from './test-support/fixture-vault.js';
import {
  createFolder,
  createFolderWithUniqueName,
  createNote,
  createNoteWithUniqueName,
  hashNote,
  moveNote,
  openVault,
  readEditorNote,
  readNote,
  renameNote,
  repairFrontmatter,
  restoreFromTrash,
  setNoteTitle,
  titleToFilenameBase,
  trashNote,
  updateNoteBlocks,
  updateNoteBlocksGuarded,
  updateNoteGuarded,
  type Vault,
  writeNote,
} from './vault.js';

async function exists(absPath: string): Promise<boolean> {
  try {
    await stat(absPath);
    return true;
  } catch {
    return false;
  }
}

describe('vault operations', () => {
  let fixture: FixtureVault;
  let vault: Vault;

  beforeEach(async () => {
    fixture = await createFixtureVault();
    vault = openVault(fixture.root, { now: () => FIXTURE_TIMESTAMP });
  });
  afterEach(async () => {
    await fixture.cleanup();
  });

  it('reads an existing note into an envelope', async () => {
    const note = await readNote(vault, 'Journal/2026-07-07.note.json');
    expect(note.meta.title).toBe('Monday');
    expect(getTags(note)).toEqual(['journal']);
  });

  it('repairs just the YAML and keeps a recoverable original, including BOM and CRLF', async () => {
    const name = 'Damaged.md';
    const path = join(fixture.root, name);
    const body = '\r\n# Walk  \r\nNext line\r\n---\r\nNo trailing newline';
    const before = `\uFEFF---\r\ntitle: Plans: autumn\r\ncustom: 17\r\n---  \r\n${body}`;
    await writeFile(path, before);
    await expect(readNote(vault, name)).rejects.toThrow('valid YAML');
    const result = await readEditorNote(vault, name);
    expect(result).toMatchObject({
      recovery: { header: 'title: Plans: autumn\r\ncustom: 17\r\n', body },
    });
    expect(await readFile(path, 'utf8')).toBe(before);
    const repair = await repairFrontmatter(
      vault,
      name,
      'title: "Plans: autumn"\ncustom: 17',
      result.hash,
    );
    expect(repair.status).toBe('saved');
    expect(await readFile(path, 'utf8')).toBe(before.replace('Plans: autumn', '"Plans: autumn"'));
    const current = await readEditorNote(vault, name);
    expect(current).toMatchObject({ note: { meta: { title: 'Plans: autumn', custom: 17 } } });
    expect(await repairFrontmatter(vault, name, 'title: overwrite', current.hash)).toEqual({
      status: 'conflict',
    });
    const backup = `${BRAIN_DIR}/${TRASH_DIRNAME}/${FIXTURE_TIMESTAMP.replace(/[:.]/g, '-')}__${name}`;
    await restoreFromTrash(vault, backup, 'Original.md');
    expect(await readFile(join(fixture.root, 'Original.md'), 'utf8')).toBe(before);
  });

  it('refuses invalid, unsupported and stale header repairs', async () => {
    const path = join(fixture.root, 'Broken.md');
    const before = '---\n- item\n---\nOriginal';
    await writeFile(path, before);
    const result = await readEditorNote(vault, 'Broken.md');
    expect(result).toHaveProperty('recovery');
    for (const header of [
      'title: [',
      '- item',
      '',
      'version: 99',
      'title: Valid\n---\nExtra body',
    ]) {
      expect(await repairFrontmatter(vault, 'Broken.md', header, result.hash)).toMatchObject({
        status: 'invalid',
      });
      expect(await readFile(path, 'utf8')).toBe(before);
    }
    await writeFile(path, 'Edited by another app');
    expect(await repairFrontmatter(vault, 'Broken.md', 'title: OK', result.hash)).toEqual({
      status: 'conflict',
    });
    expect(await readFile(path, 'utf8')).toBe('Edited by another app');
    await expect(
      repairFrontmatter(vault, 'Other.note.json', 'title: New', result.hash),
    ).rejects.toThrow(InvalidPathError);
    await expect(
      repairFrontmatter(vault, '../Other.md', 'title: New', result.hash),
    ).rejects.toThrow(InvalidPathError);
  });

  it('creates a note with version/created/updated filled in', async () => {
    const note = await createNote(vault, 'Inbox/new.note.json', { title: 'New', tags: ['todo'] });
    expect(note.version).toBe(1);
    expect(note.meta.created).toBe(FIXTURE_TIMESTAMP);
    expect(note.meta.updated).toBe(FIXTURE_TIMESTAMP);

    const onDisk = parseNote(await readFile(join(fixture.root, 'Inbox/new.note.json'), 'utf8'));
    expect(onDisk.meta.title).toBe('New');
    expect(getTags(onDisk)).toEqual(['todo']);
  });

  it('refuses to overwrite an existing note on create', async () => {
    await expect(createNote(vault, 'Journal/2026-07-07.note.json')).rejects.toBeInstanceOf(
      NoteExistsError,
    );
  });

  it('rejects paths that escape the vault or hit reserved internals', async () => {
    await expect(readNote(vault, '../outside.note.json')).rejects.toBeInstanceOf(InvalidPathError);
    await expect(readNote(vault, '.brain/x.note.json')).rejects.toBeInstanceOf(InvalidPathError);
    await expect(readNote(vault, 'notanote.txt')).rejects.toBeInstanceOf(InvalidPathError);
  });

  it('renames a note within its folder', async () => {
    const toRel = await renameNote(vault, 'Journal/2026-07-07.note.json', 'monday.note.json');
    expect(toRel).toBe('Journal/monday.note.json');
    expect(await exists(join(fixture.root, 'Journal/monday.note.json'))).toBe(true);
    expect(await exists(join(fixture.root, 'Journal/2026-07-07.note.json'))).toBe(false);
  });

  it('moves a note across folders and refuses to clobber', async () => {
    await moveNote(vault, 'Journal/2026-07-07.note.json', 'Archive/2026/mon.note.json');
    expect(await exists(join(fixture.root, 'Archive/2026/mon.note.json'))).toBe(true);

    await expect(
      moveNote(vault, 'Projects/alpha/index.note.json', 'Archive/2026/mon.note.json'),
    ).rejects.toBeInstanceOf(NoteExistsError);
  });

  it('trashes a note instead of deleting it permanently', async () => {
    const trashRel = await trashNote(vault, 'Journal/2026-07-07.note.json');
    expect(trashRel.startsWith(`${BRAIN_DIR}/${TRASH_DIRNAME}/`)).toBe(true);
    expect(await exists(join(fixture.root, 'Journal/2026-07-07.note.json'))).toBe(false);
    expect(await exists(join(fixture.root, trashRel))).toBe(true); // recoverable
  });

  it('restores a trashed note back to its path (inverse of trash) and refuses to clobber', async () => {
    const path = 'Journal/2026-07-07.note.json';
    const trashRel = await trashNote(vault, path);
    expect(await exists(join(fixture.root, path))).toBe(false);

    const restored = await restoreFromTrash(vault, trashRel, path);
    expect(restored).toBe(path);
    expect(await exists(join(fixture.root, path))).toBe(true); // back where it was
    expect(await exists(join(fixture.root, trashRel))).toBe(false); // gone from trash

    // Trash again, then restoring onto an occupied path must refuse rather than overwrite.
    const trashRel2 = await trashNote(vault, path);
    await createNote(vault, path); // something now lives at the target
    await expect(restoreFromTrash(vault, trashRel2, path)).rejects.toBeInstanceOf(NoteExistsError);
  });

  it('persists tag edits via writeNote', async () => {
    const note = await readNote(vault, 'Projects/alpha/index.note.json');
    await writeNote(vault, 'Projects/alpha/index.note.json', setTags(note, ['renamed']));
    const reread = await readNote(vault, 'Projects/alpha/index.note.json');
    expect(getTags(reread)).toEqual(['renamed']);
  });

  it('initVault marks a plain directory as a vault (idempotent)', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'brain-init-'));
    try {
      const { initVault, isVault } = await import('./vault-init.js');
      expect(await isVault(dir)).toBe(false);
      await initVault(dir, { now: () => FIXTURE_TIMESTAMP });
      expect(await isVault(dir)).toBe(true);
      await initVault(dir, { now: () => FIXTURE_TIMESTAMP }); // idempotent — no throw
      expect(await isVault(dir)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('createFolder makes an empty directory in the vault', async () => {
    await createFolder(vault, 'Archive/2026');
    expect(await exists(join(fixture.root, 'Archive/2026'))).toBe(true);
    await expect(createFolder(vault, '../escape')).rejects.toBeInstanceOf(InvalidPathError);
  });

  it('renames and trashes a folder (with its contents)', async () => {
    const { renameFolder, trashFolder } = await import('./vault.js');
    const toRel = await renameFolder(vault, 'Projects', 'Work');
    expect(toRel).toBe('Work');
    expect(await exists(join(fixture.root, 'Work/alpha/index.note.json'))).toBe(true); // content moved
    expect(await exists(join(fixture.root, 'Projects'))).toBe(false);
    await expect(renameFolder(vault, 'Work', 'bad/name')).rejects.toBeInstanceOf(InvalidPathError);

    const trashRel = await trashFolder(vault, 'Work');
    expect(trashRel.startsWith(`${BRAIN_DIR}/${TRASH_DIRNAME}/`)).toBe(true);
    expect(await exists(join(fixture.root, 'Work'))).toBe(false); // recoverable, not gone
    expect(await exists(join(fixture.root, trashRel))).toBe(true);
  });

  it.each(['Race.note.json', 'Race.md'])(
    'allows exactly one save from the same revision of %s',
    async (path) => {
      await createNote(vault, path);
      const hash = await hashNote(vault, path);
      const writes = await Promise.allSettled(
        ['one', 'two'].map((text) =>
          updateNoteBlocksGuarded(
            openVault(vault.root),
            path,
            [{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }],
            hash,
          ),
        ),
      );
      expect(writes.filter((w) => w.status === 'fulfilled')).toHaveLength(1);
      for (const result of writes) {
        if (result.status === 'fulfilled') expect(result.value).toBe(await hashNote(vault, path));
        else expect(result.reason).toBeInstanceOf(NoteConflictError);
      }
    },
  );

  it('rejects a change between parsing and publication and preserves the other writer', async () => {
    const path = 'Journal/2026-07-07.note.json';
    const hash = await hashNote(vault, path);
    const race = openVault(vault.root, {
      now: () => {
        writeFileSync(join(vault.root, path), 'external edit');
        return FIXTURE_TIMESTAMP;
      },
    });
    await expect(updateNoteGuarded(race, path, { tags: ['stale'] }, hash)).rejects.toBeInstanceOf(
      NoteConflictError,
    );
    expect(await readFile(join(vault.root, path), 'utf8')).toBe('external edit');
  });

  it('applies title, tags and body with one revision and refuses stale metadata', async () => {
    const path = 'Journal/2026-07-07.note.json';
    const hash = await hashNote(vault, path);
    const saved = await updateNoteGuarded(
      vault,
      path,
      { title: 'New', tags: ['ok'], blocks: [] },
      hash,
    );
    expect(saved.path).toBe('Journal/New.note.json');
    expect(await exists(join(vault.root, path))).toBe(false);
    expect(saved.hash).toBe(await hashNote(vault, saved.path));
    await expect(
      updateNoteGuarded(vault, saved.path, { title: 'Old', tags: [] }, hash),
    ).rejects.toBeInstanceOf(NoteConflictError);
    expect(await readNote(vault, saved.path)).toMatchObject({
      meta: { title: 'New', tags: ['ok'] },
      blocks: [],
    });
  });

  it.each([
    ['a.md', 'b.note.json'],
    ['a.note.json', 'b.md'],
    ['a.md', 'b.excalidraw'],
    ['a.excalidraw', 'b.md'],
  ])('refuses to move %s to %s without conversion', async (from, to) => {
    await writeFile(join(vault.root, from), 'original');
    await expect(moveNote(vault, from, to)).rejects.toBeInstanceOf(InvalidPathError);
    expect(await readFile(join(vault.root, from), 'utf8')).toBe('original');
    expect(await exists(join(vault.root, to))).toBe(false);
  });

  it('guarded save succeeds when the file is unchanged and rejects when it changed', async () => {
    const path = 'Journal/2026-07-07.note.json';
    const baseHash = await hashNote(vault, path);

    // Unchanged → guarded save succeeds and returns a new hash.
    const newHash = await updateNoteBlocksGuarded(vault, path, [{ type: 'paragraph' }], baseHash);
    expect(newHash).not.toBe(baseHash);

    // Simulate an external write, then a guarded save against the now-stale hash → conflict.
    await updateNoteBlocks(vault, path, [{ type: 'paragraph', content: [] }]);
    await expect(
      updateNoteBlocksGuarded(vault, path, [{ type: 'heading' }], newHash),
    ).rejects.toBeInstanceOf(NoteConflictError);
  });

  it('renameNote rejects names with a bad extension or a path separator', async () => {
    const path = 'Journal/2026-07-07.note.json';
    await expect(renameNote(vault, path, 'no-extension')).rejects.toBeInstanceOf(InvalidPathError);
    await expect(renameNote(vault, path, 'a/b.note.json')).rejects.toBeInstanceOf(InvalidPathError);
  });

  it('guarded save on a note that no longer exists rejects (not a silent success)', async () => {
    const path = 'Journal/2026-07-07.note.json';
    const baseHash = await hashNote(vault, path);
    await trashNote(vault, path); // the note is gone from its path
    await expect(
      updateNoteBlocksGuarded(vault, path, [{ type: 'paragraph' }], baseHash),
    ).rejects.toBeTruthy();
  });

  it('writes deterministic serialised bytes', async () => {
    const note = await readNote(vault, 'Journal/2026-07-07.note.json');
    await writeNote(vault, 'Journal/2026-07-07.note.json', note);
    const bytes = await readFile(join(fixture.root, 'Journal/2026-07-07.note.json'), 'utf8');
    expect(bytes).toBe(
      serializeNote({ ...note, meta: { ...note.meta, updated: FIXTURE_TIMESTAMP } }),
    );
    expect(bytes.endsWith('}\n')).toBe(true);
  });
});

describe('naming policy (title → filename, unique names)', () => {
  let fixture: FixtureVault;
  let vault: Vault;

  beforeEach(async () => {
    fixture = await createFixtureVault();
    vault = openVault(fixture.root);
  });
  afterEach(async () => {
    await fixture.cleanup();
  });

  it('titleToFilenameBase strips separators/leading dots and collapses spaces', () => {
    expect(titleToFilenameBase('a/b\\c')).toBe('a-b-c');
    expect(titleToFilenameBase('..hidden')).toBe('hidden');
    expect(titleToFilenameBase('  many   spaces  ')).toBe('many spaces');
  });

  it('createNoteWithUniqueName de-dupes with numeric suffixes', async () => {
    expect(await createNoteWithUniqueName(vault, 'Inbox', 'Untitled')).toBe(
      'Inbox/Untitled.note.json',
    );
    expect(await createNoteWithUniqueName(vault, 'Inbox', 'Untitled')).toBe(
      'Inbox/Untitled 1.note.json',
    );
    expect(await createNoteWithUniqueName(vault, 'Inbox', 'Untitled')).toBe(
      'Inbox/Untitled 2.note.json',
    );
  });

  it('createFolderWithUniqueName de-dupes against existing tree entries', async () => {
    expect(await createFolderWithUniqueName(vault, '', 'New folder')).toBe('New folder');
    expect(await createFolderWithUniqueName(vault, '', 'New folder')).toBe('New folder 1');
  });

  it('setNoteTitle updates the title and renames the file to match (sanitized, de-duped)', async () => {
    const path = await createNoteWithUniqueName(vault, 'Inbox', 'Untitled');
    const result = await setNoteTitle(vault, path, 'My idea / draft');
    expect(result).toEqual({ path: 'Inbox/My idea - draft.note.json', title: 'My idea / draft' });
    const note = await readNote(vault, result.path);
    expect(note.meta.title).toBe('My idea / draft');

    // Colliding title → numeric suffix, never a clobber.
    const other = await createNoteWithUniqueName(vault, 'Inbox', 'Other');
    const collided = await setNoteTitle(vault, other, 'My idea / draft');
    expect(collided.path).toBe('Inbox/My idea - draft 1.note.json');

    // Blank title is a no-op; same-title rename is a no-op.
    expect(await setNoteTitle(vault, collided.path, '   ')).toEqual({
      path: collided.path,
      title: '',
    });
    expect((await setNoteTitle(vault, collided.path, 'My idea / draft')).path).toBe(collided.path);
  });
});
