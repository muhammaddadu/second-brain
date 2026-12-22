/**
 * Markdown import/export at the vault level — the interchange boundary (PRD §4.4). Whole-vault
 * export is the longevity guarantee: a vault stays usable with the app uninstalled. All of this
 * composes core primitives (tree, read, create) with the {@link markdownToBlocks}/
 * {@link blocksToMarkdown} conversion seam; no surface converts on its own.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { propertiesToMarkdownHeader, readDatabase } from './database.js';
import type { NoteEnvelope } from './envelope.js';
import { blocksToMarkdown, markdownToBlocks } from './markdown.js';
import { noteExtensionOf } from './paths.js';
import { collectNotePaths, listTree } from './tree.js';
import { type CreateNoteInput, createNote, readNote, type Vault } from './vault.js';

/** Create a new note from a Markdown string (converted to blocks on write). Refuses to clobber. */
export async function importMarkdownAsNote(
  vault: Vault,
  relPath: string,
  markdown: string,
  meta: Omit<CreateNoteInput, 'blocks'> = {},
): Promise<NoteEnvelope> {
  const blocks = await markdownToBlocks(markdown);
  return createNote(vault, relPath, { ...meta, blocks });
}

/**
 * Export one note to a Markdown string (lossy view; the JSON file stays canonical). A database
 * row's properties render as a small header block above the body (PRD §4.4, ADR 0004) so exported
 * rows stay readable with the app gone.
 */
export async function exportNoteToMarkdown(vault: Vault, relPath: string): Promise<string> {
  return snapshotToMarkdown(vault, relPath, await readNote(vault, relPath));
}

export async function snapshotToMarkdown(vault: Vault, relPath: string, note: NoteEnvelope) {
  const body = await blocksToMarkdown(note.blocks);
  if (!note.meta.properties || Object.keys(note.meta.properties).length === 0) return body;
  const dir = dirname(relPath);
  const schema = await readDatabase(vault, dir === '.' ? '' : dir);
  return propertiesToMarkdownHeader(schema, note.meta.properties) + body;
}

/**
 * Export the whole vault to Markdown files under `destDir`, mirroring the folder structure
 * (`Foo/bar.note.json` → `destDir/Foo/bar.md`; a note that is already Markdown keeps its name).
 * Returns the written relative paths. This is a tested, first-class operation, not a nicety
 * (PRD §4.4, §6).
 */
export async function exportVaultToMarkdown(vault: Vault, destDir: string): Promise<string[]> {
  const notePaths = collectNotePaths(await listTree(vault.root));
  const written: string[] = [];
  for (const notePath of notePaths) {
    const markdown = await exportNoteToMarkdown(vault, notePath);
    const ext = noteExtensionOf(notePath);
    const mdRelPath = `${ext ? notePath.slice(0, -ext.length) : notePath}.md`;
    const abs = join(destDir, mdRelPath);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, markdown, 'utf8');
    written.push(mdRelPath);
  }
  return written;
}
