/**
 * Vault path & naming conventions — one home for every reserved name, extension, marker character,
 * and the pure helpers that apply them. Deliberately **side-effect free with no Node imports** so
 * the desktop renderer can value-import it via the `@brain/core/paths` subexport (the main core
 * barrel pulls in fs/sqlite and is type-only from the renderer).
 * See docs/architecture/data-model.md § "The vault".
 */

export const DRAWING_EXTENSION = '.excalidraw';
export function isDrawing(path: string) {
  return path.endsWith(DRAWING_EXTENSION);
}

export const NOTE_EXTENSION = '.note.json';

/** Extension of a Markdown-format note (YAML frontmatter + Markdown body) — ADR 0013. */
export const MARKDOWN_NOTE_EXTENSION = '.md';

/**
 * The id of a note format. A note's format is resolved from **its own extension** (ADR 0013), never
 * from a vault-wide mode; a vault records only which format *new* notes get.
 */
export type NoteFormatId = 'json' | 'markdown';

/** Every note format's id → extension. The one mapping; nothing hardcodes a pair. */
export const NOTE_FORMAT_EXTENSIONS: Record<NoteFormatId, string> = {
  json: NOTE_EXTENSION,
  markdown: MARKDOWN_NOTE_EXTENSION,
};

/** Every note format id, for UIs/CLIs that need to offer or validate a choice. */
export const NOTE_FORMAT_IDS = Object.keys(NOTE_FORMAT_EXTENSIONS) as NoteFormatId[];

/** Every extension a note file may have. A file ending in none of these is not a note. */
export const NOTE_EXTENSIONS: readonly string[] = Object.values(NOTE_FORMAT_EXTENSIONS);

/** The format used for new notes when a vault doesn't say otherwise. */
export const DEFAULT_NOTE_FORMAT: NoteFormatId = 'json';

/** Reserved directory at the vault root holding derived/app internals; never part of the note tree. */
export const BRAIN_DIR = '.brain';

/**
 * Git's own directory. Named and listed explicitly rather than relying on the dot-directory rule
 * below: a vault is frequently inside a git repo, and writing into `.git` can corrupt the
 * repository — so "never touch `.git`" is a standing guarantee, not a side effect of a heuristic
 * someone might later relax. (It is a *file* in worktrees and submodules; that case can't be a note
 * either, since it has no note extension.)
 */
export const GIT_DIR = '.git';

/**
 * Directory names never treated as vault content, at any depth — never walked, listed, indexed,
 * watched, read, or written by any surface.
 *
 * This became load-bearing when `.md` became a note extension (ADR 0013): a JSON vault only ever
 * contained notes the app itself created, so junk directories were invisible, but a folder of
 * Markdown is often a *project* folder. Without this, opening one lists every `README.md` in
 * `node_modules` as a note (thousands of them), Markdown-converts each to index it, and points a
 * recursive watcher at `.git` — which is exactly how the app locks up.
 */
export const IGNORED_DIRNAMES: readonly string[] = [
  GIT_DIR,
  BRAIN_DIR,
  'node_modules',
  '__pycache__',
  'venv',
  'target', // Rust/Java build output
  'vendor', // Go/PHP dependencies
];

/**
 * Whether a directory should be skipped when walking a vault: one of {@link IGNORED_DIRNAMES}, or any
 * other dot-directory (tool config like `.obsidian`/`.vscode`, VCS internals). One predicate so the
 * tree, the watcher, format detection, and the path trust boundary can never disagree about what's
 * content.
 */
export function isIgnoredDirName(name: string): boolean {
  return IGNORED_DIRNAMES.includes(name) || name.startsWith('.');
}

/**
 * Whether a vault-relative path lies inside an ignored directory at any depth. This is the check the
 * **trust boundary** uses (see core's `resolveInVault`), so no caller — app, CLI, MCP, or agent — can
 * read or write through an ignored directory even by naming it directly (`.git/hooks/notes.md`).
 * Hiding such paths from the tree is not enough on its own.
 */
export function isIgnoredPath(relPath: string): boolean {
  return relPath.split(/[\\/]/).some((segment) => segment !== '' && isIgnoredDirName(segment));
}

/** Soft-deleted notes live here, under {@link BRAIN_DIR}. */
export const TRASH_DIRNAME = 'trash';

/** Derived SQLite index, under {@link BRAIN_DIR}. Safe to delete; rebuildable. */
export const INDEX_DB = 'index.db';

/** Marker file (under {@link BRAIN_DIR}) that identifies a directory as a Second Brain vault. */
export const VAULT_MARKER_FILE = 'vault.json';

/** Owner-defined agent rules — plain Markdown at the vault root (deliberate exception to the note format). */
export const RULES_FILE = 'RULES.md';

/** App-maintained guide telling an AI agent how to work with this vault directly (plain Markdown at the root). */
export const AGENT_GUIDE_FILE = 'AGENTS.md';

/**
 * Per-folder manual-order sidecar (a JSON array of child entry names in display order). Lives inside
 * the folder it orders so the order travels with the content on move/copy. Advisory: missing or
 * partial → unlisted children fall back to the default folders-first, alphabetical sort.
 * See docs/adr/0005-manual-ordering-per-folder-sidecar.md and docs/architecture/data-model.md.
 */
export const ORDER_FILE = '.order.json';

/** Owner-reviewed project lessons, outside the note tree and index. */
export const AGENT_MEMORY_FILE = 'agent-memory.json';

/**
 * Database descriptor: a folder containing this file is a database — its notes are rows, the file
 * holds the typed property schema and saved views (ADR 0004). Documented in data-model § Databases.
 */
export const DATABASE_FILE = 'database.json';

/**
 * Markers FTS5 wraps around matched terms in a search snippet. Private-use-area code points, so
 * they never collide with literal text in a note (unlike `[`/`]`). The renderer highlights runs
 * between them; the CLI strips them. One contract, defined here only.
 */
export const SNIPPET_OPEN = '\uE000';
export const SNIPPET_CLOSE = '\uE001';

/**
 * Files at the vault **root** that are app/owner infrastructure rather than notes. The two guides are plain
 * Markdown by deliberate exception (see {@link RULES_FILE}, {@link AGENT_GUIDE_FILE}), so once `.md`
 * became a note extension they had to be named as reserved — otherwise a Markdown vault would list
 * its own rules and agent guide as notes, and a write could clobber them.
 */
export const RESERVED_ROOT_FILES: readonly string[] = [
  RULES_FILE,
  AGENT_GUIDE_FILE,
  AGENT_MEMORY_FILE,
];

/** Whether a vault-relative path is a reserved root file (and so never a note). */
export function isReservedRootFile(relPath: string): boolean {
  return RESERVED_ROOT_FILES.includes(relPath);
}

/**
 * The note extension `path` ends with, or null if it is not a note file. Longest match wins, so
 * `a.note.json` is JSON rather than being mistaken for another format's suffix.
 */
export function noteExtensionOf(path: string): string | null {
  let found: string | null = null;
  for (const ext of NOTE_EXTENSIONS) {
    if (path.endsWith(ext) && path.length > ext.length && (!found || ext.length > found.length)) {
      found = ext;
    }
  }
  return found;
}

/** The format id of a note path, or null if the path is not a note file. */
export function noteFormatOf(path: string): NoteFormatId | null {
  const ext = noteExtensionOf(path);
  if (!ext) return null;
  return (NOTE_FORMAT_IDS.find((id) => NOTE_FORMAT_EXTENSIONS[id] === ext) ??
    null) as NoteFormatId | null;
}

/**
 * Whether a vault-relative path names a note file: a known note extension, not a reserved root
 * file. The single predicate the tree, index, and vault layer all share.
 */
export function isNoteFile(relPath: string): boolean {
  return noteExtensionOf(relPath) !== null && !isReservedRootFile(relPath);
}

/** The on-disk entry name used as an order key: the dir name for a folder, the filename for a note. */
export function entryName(node: {
  name: string;
  type: 'folder' | 'note' | 'drawing';
  format?: NoteFormatId;
}): string {
  if (node.type === 'folder') return node.name;
  if (node.type === 'drawing') return node.name + DRAWING_EXTENSION;
  return `${node.name}${NOTE_FORMAT_EXTENSIONS[node.format ?? DEFAULT_NOTE_FORMAT]}`;
}

/** A note's display name from its path: the filename without whichever note extension it carries. */
export function noteDisplayName(path: string): string {
  const base = path.split('/').pop() ?? path;
  const ext = isDrawing(base) ? DRAWING_EXTENSION : noteExtensionOf(base);
  return ext ? base.slice(0, -ext.length) : base;
}

/** Swap a note path's extension for another format's — the rename half of a format conversion. */
export function notePathInFormat(relPath: string, format: NoteFormatId): string {
  const ext = noteExtensionOf(relPath);
  const base = ext ? relPath.slice(0, -ext.length) : relPath;
  return `${base}${NOTE_FORMAT_EXTENSIONS[format]}`;
}

/** A note's display title: its metadata title when set, else {@link noteDisplayName}. */
export function noteTitle(path: string, metaTitle: unknown): string {
  if (typeof metaTitle === 'string' && metaTitle.trim()) return metaTitle;
  return noteDisplayName(path);
}
