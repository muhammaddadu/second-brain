/**
 * Vault bootstrap: the `.brain/vault.json` marker (what makes a folder a vault), the default note
 * format recorded in it, format detection for folders we didn't create, and keeping `.brain/` out of
 * a git-tracked vault. Schema in docs/architecture/data-model.md § "Vault marker"; the per-file
 * format rule is ADR 0013.
 *
 * The marker is read-write from E12 on: it was write-once when it only held a creation stamp, but the
 * owner can change the default format later.
 */
import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { atomicWriteFile } from './atomic.js';
import {
  BRAIN_DIR,
  DEFAULT_NOTE_FORMAT,
  isIgnoredDirName,
  isNoteFile,
  NOTE_FORMAT_EXTENSIONS,
  type NoteFormatId,
  noteFormatOf,
  VAULT_MARKER_FILE,
} from './paths.js';
import { type Clock, openVault, pathExists, type Vault, type VaultOptions } from './vault.js';

/** Current marker schema version. */
export const CURRENT_MARKER_VERSION = 1;

/** The parsed `.brain/vault.json`. */
export interface VaultMarker {
  version: number;
  created?: string;
  /** Format for new notes. Absent in markers written before E12 → {@link DEFAULT_NOTE_FORMAT}. */
  defaultNoteFormat: NoteFormatId;
}

/** How many directory entries to look at when inferring an unmarked folder's format. */
const DETECT_SCAN_LIMIT = 2000;

/** The line that keeps app internals out of a git-tracked vault, and the comment above it. */
const GITIGNORE_ENTRY = `${BRAIN_DIR}/`;
const GITIGNORE_COMMENT = '# Second Brain app internals (derived index, trash) — safe to ignore';

function markerPath(root: string): string {
  return join(resolve(root), BRAIN_DIR, VAULT_MARKER_FILE);
}

function isFormatId(value: unknown): value is NoteFormatId {
  return typeof value === 'string' && value in NOTE_FORMAT_EXTENSIONS;
}

/** Whether a directory is a Second Brain vault (has the marker under {@link BRAIN_DIR}). */
export async function isVault(root: string): Promise<boolean> {
  return pathExists(markerPath(root));
}

/**
 * Read a vault's marker, or null if the folder isn't a vault (or the marker is unreadable/corrupt —
 * treated as "not a vault" rather than throwing, so a damaged marker can be re-created).
 */
export async function readVaultMarker(root: string): Promise<VaultMarker | null> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(markerPath(root), 'utf8'));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  return {
    version: typeof record.version === 'number' ? record.version : CURRENT_MARKER_VERSION,
    ...(typeof record.created === 'string' ? { created: record.created } : {}),
    defaultNoteFormat: isFormatId(record.defaultNoteFormat)
      ? record.defaultNoteFormat
      : DEFAULT_NOTE_FORMAT,
  };
}

/** Write a vault's marker (deterministic key order, atomic). */
async function writeVaultMarker(root: string, marker: VaultMarker): Promise<VaultMarker> {
  const ordered = {
    version: marker.version,
    ...(marker.created ? { created: marker.created } : {}),
    defaultNoteFormat: marker.defaultNoteFormat,
  };
  await atomicWriteFile(markerPath(root), `${JSON.stringify(ordered, null, 2)}\n`);
  return marker;
}

/**
 * Change the format new notes get. Existing notes are untouched — they keep their own format until
 * converted (ADR 0013), so this is safe to flip at any time.
 */
export async function setDefaultNoteFormat(
  root: string,
  format: NoteFormatId,
  now: Clock = () => new Date().toISOString(),
): Promise<VaultMarker> {
  const existing = await readVaultMarker(root);
  return writeVaultMarker(root, {
    version: existing?.version ?? CURRENT_MARKER_VERSION,
    created: existing?.created ?? now(),
    defaultNoteFormat: format,
  });
}

/**
 * Infer the note format of a folder we didn't create, by looking at what's already in it (top level
 * first, then one level down — enough to classify a `docs/`-style tree without walking a huge vault).
 * A folder holding Markdown notes and no JSON notes is a Markdown vault; anything else (including an
 * empty folder) defaults to {@link DEFAULT_NOTE_FORMAT}. This is what makes "open my existing
 * Markdown folder" work with no import step.
 */
export async function detectVaultFormat(root: string): Promise<NoteFormatId> {
  const counts: Record<NoteFormatId, number> = { json: 0, markdown: 0 };
  let scanned = 0;

  const scan = async (absDir: string, relDir: string, depth: number): Promise<void> => {
    if (scanned >= DETECT_SCAN_LIMIT) return;
    let entries: Dirent[];
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    const subdirs: string[] = [];
    for (const entry of entries) {
      if (scanned >= DETECT_SCAN_LIMIT) return;
      if (entry.isDirectory()) {
        // Same ignore rule as the tree walk, so detection never counts a `node_modules` README.
        if (!isIgnoredDirName(entry.name)) subdirs.push(entry.name);
        continue;
      }
      scanned += 1;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (!isNoteFile(rel)) continue;
      const format = noteFormatOf(rel);
      if (format) counts[format] += 1;
    }
    if (depth > 0) {
      for (const name of subdirs) {
        await scan(join(absDir, name), relDir ? `${relDir}/${name}` : name, depth - 1);
      }
    }
  };

  await scan(resolve(root), '', 1);
  if (counts.markdown > 0 && counts.json === 0) return 'markdown';
  return DEFAULT_NOTE_FORMAT;
}

/**
 * Keep `.brain/` out of version control when the vault is (inside) a git repo. The derived index,
 * its WAL, and the trash are machine-local artefacts — committing them is noise at best and a
 * conflict source at worst. Only ever *appends* a line to an existing `.gitignore` (never rewrites
 * it), and does nothing at all when the folder isn't git-tracked.
 *
 * Returns true when a line was added.
 */
export async function ensureBrainGitignored(root: string): Promise<boolean> {
  const abs = resolve(root);
  // `.git` is a directory in a normal clone and a file in a worktree/submodule — both count.
  if (!(await pathExists(join(abs, '.git')))) return false;

  const gitignorePath = join(abs, '.gitignore');
  let existing = '';
  try {
    existing = await readFile(gitignorePath, 'utf8');
  } catch {
    // No .gitignore yet — we'll create one.
  }
  const lines = existing.split('\n').map((line) => line.trim());
  // Any of these already covers us; don't add a duplicate.
  if (
    lines.some((line) => line === GITIGNORE_ENTRY || line === BRAIN_DIR || line === `/${BRAIN_DIR}`)
  ) {
    return false;
  }
  const prefix = existing === '' ? '' : existing.endsWith('\n') ? '' : '\n';
  await atomicWriteFile(
    gitignorePath,
    `${existing}${prefix}${existing ? '\n' : ''}${GITIGNORE_COMMENT}\n${GITIGNORE_ENTRY}\n`,
  );
  return true;
}

export interface InitVaultOptions {
  now?: Clock;
  /**
   * Format for new notes. Only used when creating the marker; an existing vault keeps its recorded
   * format. Omitted → inferred with {@link detectVaultFormat}, so an existing Markdown folder stays
   * Markdown.
   */
  defaultFormat?: NoteFormatId;
}

/**
 * Create the directory (if needed) and mark it as a vault by writing the {@link VAULT_MARKER_FILE}
 * under {@link BRAIN_DIR}. Idempotent — safe to call on an existing vault, whose recorded format is
 * left alone. Also ensures `.brain/` is gitignored when the folder is a git repo. This is what makes
 * first-run setup "create a folder and go" without the user hand-building anything.
 *
 * Returns the effective marker, so the caller can open the vault with the right default format.
 */
export async function initVault(
  root: string,
  options: InitVaultOptions = {},
): Promise<VaultMarker> {
  const abs = resolve(root);
  const now = options.now ?? (() => new Date().toISOString());
  const existing = await readVaultMarker(abs);
  const marker: VaultMarker = existing ?? {
    version: CURRENT_MARKER_VERSION,
    created: now(),
    defaultNoteFormat: options.defaultFormat ?? (await detectVaultFormat(abs)),
  };
  if (!existing) await writeVaultMarker(abs, marker);
  await ensureBrainGitignored(abs);
  return marker;
}

/**
 * Open an existing folder as a vault with the format it actually uses: the marker's recorded default
 * when there is one, otherwise inferred from the files. The convenience every surface wants — plain
 * {@link openVault} is sync and can't read the marker, so it defaults to JSON.
 */
export async function loadVault(
  root: string,
  options: Omit<VaultOptions, 'defaultFormat'> = {},
): Promise<Vault> {
  const marker = await readVaultMarker(root);
  const defaultFormat = marker?.defaultNoteFormat ?? (await detectVaultFormat(root));
  return openVault(root, { ...options, defaultFormat });
}
