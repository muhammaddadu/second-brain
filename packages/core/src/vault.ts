/**
 * Vault operations — the one place every surface (app, CLI, MCP) goes through for note I/O.
 * Mutations write via {@link atomicWriteFile} (ADR 0002) and never overwrite silently: creates
 * refuse an existing target and deletes move to trash. The clock is injected so tests get
 * deterministic timestamps (AGENTS.md § Engineering Principles → dependency injection).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { atomicWriteFile } from './atomic.js';
import { CURRENT_ENVELOPE_VERSION, type NoteEnvelope, type NoteMeta, setTags } from './envelope.js';
import { InvalidPathError, NoteConflictError, NoteExistsError, NoteParseError } from './errors.js';
import { FrontmatterError, frontmatterSource, splitFrontmatter } from './frontmatter.js';
import { type NoteFormat, type NoteText, noteFormatForPath } from './note-format.js';
import {
  BRAIN_DIR,
  DEFAULT_NOTE_FORMAT,
  DRAWING_EXTENSION,
  isDrawing,
  isIgnoredPath,
  isReservedRootFile,
  NOTE_FORMAT_EXTENSIONS,
  type NoteFormatId,
  noteDisplayName,
  noteExtensionOf,
  ORDER_FILE,
  RULES_FILE,
  TRASH_DIRNAME,
} from './paths.js';
import { listTree } from './tree.js';
import { withVaultWriteLock } from './write-lock.js';

/** A clock returning an ISO-8601 timestamp; injected for deterministic tests. */
export type Clock = () => string;

export interface VaultOptions {
  /** Defaults to wall-clock ISO time. */
  now?: Clock;
  /**
   * Format for **new** notes in this vault (ADR 0013). Existing notes are always read and written in
   * their own format, resolved from their extension — this only decides what `createNote` and
   * friends produce. Defaults to {@link DEFAULT_NOTE_FORMAT}; surfaces normally pass the value
   * recorded in the vault marker (see `loadVault`).
   */
  defaultFormat?: NoteFormatId;
}

export interface Vault {
  readonly root: string;
  readonly now: Clock;
  /** Format used for notes this vault creates; per-file format still wins on read/write. */
  readonly defaultFormat: NoteFormatId;
}

/** Fields a caller may set when creating a note; the rest of the envelope is filled in. */
export interface CreateNoteInput {
  title?: string;
  tags?: readonly string[];
  blocks?: unknown[];
  /** Database row values (ADR 0004), keyed by stable property id. Set in one write for bulk import. */
  properties?: Record<string, unknown>;
}

/** The wall-clock ISO timestamp source used when no clock is injected. */
const defaultClock: Clock = () => new Date().toISOString();

/** Open a vault rooted at an absolute directory path. Does not touch the filesystem. */
export function openVault(root: string, options: VaultOptions = {}): Vault {
  return {
    root: resolve(root),
    now: options.now ?? defaultClock,
    defaultFormat: options.defaultFormat ?? DEFAULT_NOTE_FORMAT,
  };
}

/** The extension new notes in this vault get — the vault's default format's extension. */
export function defaultNoteExtension(vault: Vault): string {
  return NOTE_FORMAT_EXTENSIONS[vault.defaultFormat];
}

/**
 * Resolve any vault-relative path to an absolute path, rejecting anything that escapes the vault
 * root or reaches into a directory the vault never touches ({@link isIgnoredPath} — `.git`,
 * {@link BRAIN_DIR}, `node_modules`, …). The trust boundary for caller paths.
 */
export function resolveInVault(vault: Vault, relPath: string): string {
  const abs = resolve(vault.root, relPath);
  const rel = relative(vault.root, abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new InvalidPathError(`path escapes the vault: ${relPath}`);
  }
  // Nothing inside an ignored directory is vault content — `.git` above all, where a stray write can
  // corrupt the owner's repository. Hiding these from the tree is not enough: without this check a
  // caller could still name one directly (`.git/hooks/notes.md`) and have core read or write it.
  if (isIgnoredPath(rel.split(/[\\/]/).join('/'))) {
    throw new InvalidPathError(`path is inside a directory the vault never touches: ${relPath}`);
  }
  // `RULES.md` / `AGENTS.md` are plain Markdown at the root by deliberate exception; now that `.md`
  // is a note extension, vault operations must not treat them as notes or folders.
  if (isReservedRootFile(rel.split(/[\\/]/).join('/'))) {
    throw new InvalidPathError(`path is a reserved vault file: ${relPath}`);
  }
  return abs;
}

/**
 * Like {@link resolveInVault}, but also requires the path to be a note file in a known format —
 * and returns that format alongside the absolute path, so callers read/write through the right codec
 * without re-deriving it (ADR 0013).
 */
function resolveNote(vault: Vault, relPath: string): { abs: string; format: NoteFormat } {
  const format = noteFormatForPath(relPath);
  return { abs: resolveInVault(vault, relPath), format };
}

/** Just the absolute path of a note, for operations that move bytes without parsing them. */
export function resolveNotePath(vault: Vault, relPath: string): string {
  return isDrawing(relPath) ? resolveInVault(vault, relPath) : resolveNote(vault, relPath).abs;
}

/** Whether a filesystem path exists. Shared with vault-init (one implementation). */
export async function pathExists(absPath: string): Promise<boolean> {
  try {
    await stat(absPath);
    return true;
  } catch {
    return false;
  }
}

/** Read and parse a note by its vault-relative path, in whichever format the file uses. */
export async function readNote(vault: Vault, relPath: string): Promise<NoteEnvelope> {
  const { abs, format } = resolveNote(vault, relPath);
  return format.parse(await readFile(abs, 'utf8'));
}

/** The read token always describes the same bytes as the returned document. */
export async function readNoteSnapshot(vault: Vault, path: string, expected?: string) {
  const { abs, format } = resolveNote(vault, path);
  const bytes = await readFile(abs);
  const hash = contentHash(bytes);
  if (expected !== undefined) assertVersion(path, hash, expected);
  return { note: await format.parse(bytes.toString('utf8')), hash };
}

function contentHash(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

export type EditorNote =
  | { note: NoteEnvelope; hash: string }
  | { recovery: { header: string; body: string; hint: string }; hash: string; root: string };

/** Hash the same snapshot we parse. Only broken Markdown headers get a read-only recovery view. */
export async function readEditorNote(vault: Vault, path: string): Promise<EditorNote> {
  const { abs, format } = resolveNote(vault, path);
  const bytes = await readFile(abs);
  const text = bytes.toString('utf8');
  const hash = contentHash(bytes);
  try {
    return { note: await format.parse(text), hash };
  } catch (error) {
    if (format.id !== 'markdown' || !(error instanceof FrontmatterError)) throw error;
    const source = frontmatterSource(text);
    if (!source) throw error;
    const { header, body } = source;
    return { recovery: { header, body, hint: error.hint }, hash, root: vault.root };
  }
}

export type RepairResult =
  { status: 'saved' } | { status: 'conflict' } | { status: 'invalid'; hint: string };

/** Accept only a header from the editor. The Markdown body always comes from the original file. */
export async function repairFrontmatter(
  vault: Vault,
  path: string,
  header: string,
  baseHash: string,
): Promise<RepairResult> {
  const { abs, format } = resolveNote(vault, path);
  if (format.id !== 'markdown') throw new InvalidPathError('Expected a Markdown note.');
  const bytes = await readFile(abs);
  if (contentHash(bytes) !== baseHash) return { status: 'conflict' };
  const text = bytes.toString('utf8');
  const source = frontmatterSource(text);
  if (!source || !Buffer.from(text).equals(bytes)) {
    return { status: 'invalid', hint: 'This file needs to be repaired in a text editor.' };
  }
  // A stale or forged request must never replace a valid header.
  try {
    splitFrontmatter(text);
    return { status: 'conflict' };
  } catch (error) {
    if (!(error instanceof FrontmatterError)) throw error;
  }
  if (!header.trim() || /^---[ \t]*$/m.test(header)) {
    return {
      status: 'invalid',
      hint: 'Enter the fields between the two --- lines. Leave the lines themselves out.',
    };
  }
  const newline = source.opening.endsWith('\r\n') ? '\r\n' : '\n';
  const yaml = header.replace(/\r?\n$/, '').replace(/\r?\n/g, newline);
  const repaired = source.opening + yaml + newline + source.closing + source.body;
  try {
    const { parseMarkdownHead } = await import('./markdown-note.js');
    parseMarkdownHead(repaired);
  } catch (error) {
    if (error instanceof FrontmatterError) return { status: 'invalid', hint: error.hint };
    if (error instanceof NoteParseError)
      return {
        status: 'invalid',
        hint: 'Check the version field. This version of Second Brain can’t read it.',
      };
    throw error;
  }
  const mode = (await stat(abs)).mode;
  await atomicWriteFile(join(vault.root, trashRelFor(vault, path)), text, 'create', mode);
  try {
    await withVaultWriteLock(vault.root, () =>
      atomicWriteFile(abs, repaired, () => checkVersion(vault, path, baseHash), mode),
    );
  } catch (error) {
    if (error instanceof NoteConflictError) return { status: 'conflict' };
    throw error;
  }
  return { status: 'saved' };
}

/**
 * Read a note's metadata and plain text **without** building its block document — the cheap read for
 * derived views that scan the whole vault (index, link graph). Use {@link readNote} when you need the
 * document itself (the editor, export, conversion).
 */
export async function readNoteText(vault: Vault, relPath: string): Promise<NoteText> {
  if (isDrawing(relPath)) {
    const { drawingText } = await import('./drawing.js');
    return drawingText(await readFile(resolveNotePath(vault, relPath), 'utf8'));
  }
  const { abs, format } = resolveNote(vault, relPath);
  return format.readText(await readFile(abs, 'utf8'));
}

/**
 * Create a new note, filling in `version`, `created`, and `updated` (both = now). Refuses to
 * overwrite an existing file. Returns the created envelope.
 */
export async function createNote(
  vault: Vault,
  relPath: string,
  input: CreateNoteInput = {},
): Promise<NoteEnvelope> {
  const { abs, format } = resolveNote(vault, relPath);
  if (await pathExists(abs)) {
    throw new NoteExistsError(`note already exists: ${relPath}`);
  }
  const timestamp = vault.now();
  const meta: NoteMeta = {
    tags: input.tags ? [...input.tags] : [],
    created: timestamp,
    updated: timestamp,
  };
  if (input.title !== undefined) meta.title = input.title;
  if (input.properties && Object.keys(input.properties).length > 0) {
    meta.properties = input.properties;
  }
  const note: NoteEnvelope = {
    version: CURRENT_ENVELOPE_VERSION,
    meta,
    blocks: input.blocks ?? [],
  };
  const data = await format.serialize(note);
  try {
    await atomicWriteFile(abs, data, 'create');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new NoteExistsError(`note already exists: ${relPath}`);
    }
    throw error;
  }
  return note;
}

async function checkVersion(vault: Vault, path: string, expected: string) {
  assertVersion(path, await hashNote(vault, path), expected);
}

function assertVersion(path: string, actual: string, expected: string) {
  if (actual !== expected)
    throw new NoteConflictError(
      `Note changed on disk: ${path}. Read it again and merge your changes.`,
    );
}

/** Serialize outside the lock. Return the hash of our bytes, never a later writer's. */
async function commitNote(
  vault: Vault,
  path: string,
  note: NoteEnvelope,
  baseHash: string,
  renameTitle?: string,
) {
  const { abs, format } = resolveNote(vault, path);
  const timestamp = vault.now();
  const updated = {
    ...note,
    meta: { ...note.meta, created: note.meta.created ?? timestamp, updated: timestamp },
  };
  const data = await format.serialize(updated);
  const hash = contentHash(Buffer.from(data));
  return withVaultWriteLock(vault.root, async () => {
    const target = renameTitle ? await titlePath(vault, path, renameTitle) : path;
    const destination = resolveNotePath(vault, target);
    const check = () => checkVersion(vault, path, baseHash);
    await check();
    const mode = (await stat(abs)).mode;
    if (destination === abs) {
      await atomicWriteFile(abs, data, check, mode);
    } else {
      // Publish without replacing a competing create. A crash can leave two copies.
      await atomicWriteFile(destination, data, 'create', mode);
      await check();
      await rm(abs);
    }
    return { note: updated, hash, path: target };
  });
}

export async function writeNote(vault: Vault, path: string, note: NoteEnvelope, baseHash?: string) {
  return (await commitNote(vault, path, note, baseHash ?? (await hashNote(vault, path)))).note;
}

export interface NotePatch {
  title?: string;
  tags?: readonly string[];
  blocks?: unknown[];
}

/** One version check covers the entire edit, including a title-driven rename. */
export async function updateNoteGuarded(
  vault: Vault,
  path: string,
  patch: NotePatch,
  baseHash: string,
) {
  if (!baseHash) throw new NoteConflictError('Read the note before updating it.');
  const { note, hash } = await readNoteSnapshot(vault, path, baseHash);
  const title = patch.title?.trim();
  const next = patch.tags ? setTags(note, patch.tags) : note;
  if (title) next.meta.title = title;
  if (patch.blocks) next.blocks = patch.blocks;
  return commitNote(vault, path, next, hash, title);
}

export async function updateNoteBlocks(vault: Vault, path: string, blocks: unknown[]) {
  return (await updateNoteGuarded(vault, path, { blocks }, await hashNote(vault, path))).note;
}

export async function updateNoteTags(vault: Vault, path: string, tags: readonly string[]) {
  return (await updateNoteGuarded(vault, path, { tags }, await hashNote(vault, path))).note;
}

export async function updateNoteTitle(vault: Vault, path: string, title: string) {
  const { note, hash } = await readNoteSnapshot(vault, path);
  return writeNote(vault, path, { ...note, meta: { ...note.meta, title } }, hash);
}

export async function hashNote(vault: Vault, relPath: string): Promise<string> {
  return contentHash(await readFile(resolveNotePath(vault, relPath)));
}

export async function updateNoteBlocksGuarded(
  vault: Vault,
  path: string,
  blocks: unknown[],
  baseHash: string,
) {
  return (await updateNoteGuarded(vault, path, { blocks }, baseHash)).hash;
}

/** Create an empty folder at a vault-relative path (for the tree's "new folder" action). */
export async function createFolder(vault: Vault, relPath: string): Promise<void> {
  await mkdir(resolveInVault(vault, relPath), { recursive: true });
}

/** Read the owner's agent rules ({@link RULES_FILE}), or '' if none exists yet. */
export async function readRules(vault: Vault): Promise<string> {
  try {
    return await readFile(join(vault.root, RULES_FILE), 'utf8');
  } catch {
    return '';
  }
}

/** Write the owner's agent rules; a blank value removes the file (no empty RULES.md left behind). */
export async function writeRules(vault: Vault, text: string): Promise<void> {
  const path = join(vault.root, RULES_FILE);
  if (text.trim()) {
    await atomicWriteFile(path, text.endsWith('\n') ? text : `${text}\n`);
  } else {
    await rm(path, { force: true });
  }
}

/**
 * Persist a folder's manual child order by writing its {@link ORDER_FILE} sidecar (ADR 0005).
 * `folderRel` is `''` for the vault root. `orderedNames` are on-disk entry names (a folder's dir
 * name, a note's `.note.json` filename); the tree treats them as advisory, so callers needn't list
 * every child. Rejects names with path separators — the sidecar orders one folder, never reaches out.
 */
export async function setFolderOrder(
  vault: Vault,
  folderRel: string,
  orderedNames: readonly string[],
): Promise<void> {
  for (const name of orderedNames) {
    if (name.includes('/') || name.includes('\\') || name === '..') {
      throw new InvalidPathError(`order entry must be a bare child name: ${name}`);
    }
  }
  const dir = folderRel === '' ? vault.root : resolveInVault(vault, folderRel);
  await atomicWriteFile(join(dir, ORDER_FILE), `${JSON.stringify(orderedNames, null, 2)}\n`);
}

/** Move a note to a new vault-relative path (across folders). Refuses to overwrite a target. */
export async function moveNote(vault: Vault, fromRel: string, toRel: string): Promise<void> {
  const fromAbs = resolveNotePath(vault, fromRel);
  const toAbs = resolveNotePath(vault, toRel);
  if (noteExtensionOf(fromRel) !== noteExtensionOf(toRel))
    throw new InvalidPathError(
      'Keep the original extension when moving a note. Use convert to change format.',
    );
  await withVaultWriteLock(vault.root, async () => {
    if (await pathExists(toAbs)) throw new NoteExistsError(`destination already exists: ${toRel}`);
    await atomicRename(fromAbs, toAbs);
  });
}

/**
 * Rename a note within its current folder, keeping its location. `newName` includes the extension,
 * which must be the note's **own** format's extension: renaming never changes format (that would
 * leave the file's bytes in the wrong format) — `convertNote` does that.
 */
export async function renameNote(vault: Vault, relPath: string, newName: string): Promise<string> {
  const extension = (path: string) => (isDrawing(path) ? DRAWING_EXTENSION : noteExtensionOf(path));
  const currentExt = extension(relPath);
  if (!currentExt || extension(newName) !== currentExt) {
    throw new InvalidPathError(
      `new name must keep the note's ${currentExt ?? 'note'} extension: ${newName}`,
    );
  }
  if (newName.includes('/') || newName.includes('\\')) {
    throw new InvalidPathError(`new name must not contain path separators: ${newName}`);
  }
  const dir = dirname(relPath);
  const toRel = dir === '.' ? newName : `${dir}/${newName}`;
  await moveNote(vault, relPath, toRel);
  return toRel;
}

/** Sanitize a display title into a safe filename base: no separators or leading dots, spaces collapsed. */
export function titleToFilenameBase(title: string): string {
  return title.replace(/[\\/]/g, '-').replace(/^\.+/, '').replace(/\s+/g, ' ').trim();
}

/** The nth free-name candidate for `base`: "Base", "Base 1", "Base 2", … */
function numberedName(base: string, n: number): string {
  return `${base}${n === 0 ? '' : ` ${n}`}`;
}

/**
 * Create a note in `folder` ('' = root) under the first free name derived from `base`
 * ("Untitled", "Untitled 1", …). The naming policy lives here so every surface de-dupes identically.
 */
export async function createNoteWithUniqueName(
  vault: Vault,
  folder: string,
  base: string,
): Promise<string> {
  const extension = defaultNoteExtension(vault);
  for (let n = 0; ; n += 1) {
    const name = `${numberedName(base, n)}${extension}`;
    const relPath = folder ? `${folder}/${name}` : name;
    try {
      await createNote(vault, relPath, { title: base });
      return relPath;
    } catch (error) {
      if (error instanceof NoteExistsError) continue;
      throw error;
    }
  }
}

/** Create a folder under `parent` ('' = root) with the first free name derived from `base`. */
export async function createFolderWithUniqueName(
  vault: Vault,
  parent: string,
  base: string,
): Promise<string> {
  const existing = new Set((await listTree(vault.root)).map((n) => n.path));
  for (let n = 0; ; n += 1) {
    const relPath = parent ? `${parent}/${numberedName(base, n)}` : numberedName(base, n);
    if (!existing.has(relPath)) {
      await createFolder(vault, relPath);
      return relPath;
    }
  }
}

/**
 * Set a note's display title and rename its file to match (sanitized via
 * {@link titleToFilenameBase}, de-duplicated with a numeric suffix in the same folder). The one
 * implementation of "title drives the filename" — app, CLI, and MCP all go through it.
 * Returns the (possibly new) path and the applied title.
 */
export async function setNoteTitle(
  vault: Vault,
  relPath: string,
  title: string,
): Promise<{ path: string; title: string }> {
  const trimmed = title.trim();
  if (!trimmed) return { path: relPath, title: '' };
  const { path } = await updateNoteGuarded(
    vault,
    relPath,
    { title: trimmed },
    await hashNote(vault, relPath),
  );
  return { path, title: trimmed };
}

async function titlePath(vault: Vault, path: string, title: string) {
  const base = titleToFilenameBase(title);
  if (!base || base === noteDisplayName(path)) return path;
  const extension = noteFormatForPath(path).extension;
  const dir = dirname(path);
  for (let n = 0; ; n += 1) {
    const name = `${numberedName(base, n)}${extension}`;
    const target = dir === '.' ? name : `${dir}/${name}`;
    if (path === target || !(await pathExists(resolveNotePath(vault, target)))) return target;
  }
}

/**
 * The vault-relative trash destination for an entry: a filesystem-safe timestamp prefix keeps
 * repeated deletes of the same name from colliding. Shared by note and folder soft-deletes.
 */
function trashRelFor(vault: Vault, relPath: string): string {
  const stamp = vault.now().replace(/[:.]/g, '-');
  return `${BRAIN_DIR}/${TRASH_DIRNAME}/${stamp}__${basename(relPath)}`;
}

/**
 * Soft-delete a note: move it under {@link BRAIN_DIR}/{@link TRASH_DIRNAME} rather than removing
 * it (no silent data loss — PRD §4.2). Returns the vault-relative trash path it now lives at.
 */
export async function trashNote(vault: Vault, relPath: string): Promise<string> {
  const fromAbs = resolveNotePath(vault, relPath);
  const trashRel = trashRelFor(vault, relPath);
  await withVaultWriteLock(vault.root, () => atomicRename(fromAbs, join(vault.root, trashRel)));
  return trashRel;
}

/** Rename a folder in place (keeping its parent). Refuses to overwrite. Returns the new path. */
export async function renameFolder(
  vault: Vault,
  relPath: string,
  newName: string,
): Promise<string> {
  if (newName.includes('/') || newName.includes('\\')) {
    throw new InvalidPathError(`new name must not contain path separators: ${newName}`);
  }
  const fromAbs = resolveInVault(vault, relPath);
  const parent = dirname(relPath);
  const toRel = parent === '.' ? newName : `${parent}/${newName}`;
  const toAbs = resolveInVault(vault, toRel);
  if (await pathExists(toAbs)) {
    throw new NoteExistsError(`destination already exists: ${toRel}`);
  }
  await atomicRename(fromAbs, toAbs);
  return toRel;
}

/** Move a folder (and its contents) to a new vault-relative path. Refuses to overwrite. */
export async function moveFolder(vault: Vault, fromRel: string, toRel: string): Promise<void> {
  const fromAbs = resolveInVault(vault, fromRel);
  const toAbs = resolveInVault(vault, toRel);
  if (await pathExists(toAbs)) {
    throw new NoteExistsError(`destination already exists: ${toRel}`);
  }
  await atomicRename(fromAbs, toAbs);
}

/** Soft-delete a folder (and its contents) to trash. Returns the trash path it now lives at. */
export async function trashFolder(vault: Vault, relPath: string): Promise<string> {
  const fromAbs = resolveInVault(vault, relPath);
  const trashRel = trashRelFor(vault, relPath);
  await withVaultWriteLock(vault.root, () => atomicRename(fromAbs, join(vault.root, trashRel)));
  return trashRel;
}

/** rename that first ensures the destination directory exists. */
async function atomicRename(fromAbs: string, toAbs: string): Promise<void> {
  await mkdir(dirname(toAbs), { recursive: true });
  await rename(fromAbs, toAbs);
}

/**
 * Move a soft-deleted entry from the trash back to a vault-relative path — the inverse of
 * {@link trashNote}/{@link trashFolder}, powering the app's Undo. `trashRel` is the path returned
 * by the trash call (under {@link BRAIN_DIR}); `toRel` is where it should reappear. Refuses to
 * overwrite an existing target.
 */
export async function restoreFromTrash(
  vault: Vault,
  trashRel: string,
  toRel: string,
): Promise<string> {
  const fromAbs = join(vault.root, trashRel); // trusted internal path (lives under .brain/trash)
  const toAbs = resolveInVault(vault, toRel);
  if (await pathExists(toAbs)) {
    throw new NoteExistsError(`cannot restore — something already exists at: ${toRel}`);
  }
  await atomicRename(fromAbs, toAbs);
  return toRel;
}

/** Permanently remove everything under the vault's trash directory. */
export async function emptyTrash(vault: Vault): Promise<void> {
  await rm(join(vault.root, BRAIN_DIR, TRASH_DIRNAME), { recursive: true, force: true });
}
