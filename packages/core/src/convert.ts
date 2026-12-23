/**
 * Note format conversion — rewrite a note (or a whole vault) in the other on-disk format (ADR 0013).
 * Distinct from Markdown *export*, which produces a separate tree and leaves the vault alone: this
 * replaces the note's file in place, moving the original to trash so the operation is recoverable
 * (AGENTS.md → no silent data loss).
 *
 * Timestamps are deliberately **not** touched: converting is a change of representation, not an edit,
 * so `updated` keeps whatever the note already had.
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile } from './atomic.js';
import { NoteExistsError } from './errors.js';
import { noteFormat } from './note-format.js';
import { type NoteFormatId, noteFormatOf, notePathInFormat } from './paths.js';
import { collectNotePaths, listTree } from './tree.js';
import { pathExists, readNote, trashNote, type Vault } from './vault.js';
import { setDefaultNoteFormat } from './vault-init.js';

/** What happened to one note. `converted: false` means it was already in the target format. */
export type ConvertNoteResult =
  | { converted: true; from: string; to: string; trashed: string }
  | { converted: false; path: string };

/** Outcome of a whole-vault conversion; per-note failures are reported, never thrown. */
export interface ConvertVaultResult {
  converted: { from: string; to: string }[];
  skipped: string[];
  failed: { path: string; reason: string }[];
}

/** Progress callback for a whole-vault conversion (1-based `done` of `total`). */
export type ConvertProgress = (progress: { done: number; total: number; path: string }) => void;

/**
 * Convert one note to `to`. No-ops (without touching the file) when it is already in that format.
 * Refuses to overwrite an existing file at the destination path.
 */
export async function convertNote(
  vault: Vault,
  relPath: string,
  to: NoteFormatId,
): Promise<ConvertNoteResult> {
  if (noteFormatOf(relPath) === to) return { converted: false, path: relPath };

  // Read through the note's *current* format before anything is written.
  const note = await readNote(vault, relPath);
  const toRel = notePathInFormat(relPath, to);
  const toAbs = vaultAbsolute(vault, toRel);
  if (await pathExists(toAbs)) {
    throw new NoteExistsError(`cannot convert — something already exists at: ${toRel}`);
  }

  // Write the new file first, then retire the old one: a crash between the two leaves both files
  // (visible, recoverable) rather than neither.
  const mode = (await stat(vaultAbsolute(vault, relPath))).mode;
  await atomicWriteFile(toAbs, await noteFormat(to).serialize(note), 'create', mode);
  const trashed = await trashNote(vault, relPath);
  return { converted: true, from: relPath, to: toRel, trashed };
}

/**
 * Convert every note in the vault to `to` and record it as the vault's default for new notes.
 * A note that fails to convert is reported and skipped — one malformed file can't abort the pass.
 * The caller should reopen the vault afterwards (`loadVault`) to pick up the new default format.
 */
export async function convertVault(
  vault: Vault,
  to: NoteFormatId,
  onProgress?: ConvertProgress,
): Promise<ConvertVaultResult> {
  const paths = collectNotePaths(await listTree(vault.root));
  const result: ConvertVaultResult = { converted: [], skipped: [], failed: [] };

  let done = 0;
  for (const path of paths) {
    done += 1;
    onProgress?.({ done, total: paths.length, path });
    try {
      const outcome = await convertNote(vault, path, to);
      if (outcome.converted) result.converted.push({ from: outcome.from, to: outcome.to });
      else result.skipped.push(outcome.path);
    } catch (error) {
      result.failed.push({
        path,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  await setDefaultNoteFormat(vault.root, to, vault.now);
  return result;
}

/**
 * Absolute path of a vault-relative path. Safe without re-validation: the target is derived from a
 * path `readNote` already accepted, with only its extension swapped.
 */
function vaultAbsolute(vault: Vault, relPath: string): string {
  return join(vault.root, relPath);
}
