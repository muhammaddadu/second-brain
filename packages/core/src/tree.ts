/**
 * Folder/note tree listing. Walks the vault directory, surfacing folders and note files while
 * ignoring non-content directories ({@link isIgnoredDirName} — our `.brain`, dot-dirs like `.git`
 * and `.obsidian`, and dependency folders like `node_modules`) and non-note files (e.g. RULES.md). Paths are
 * vault-relative and POSIX-separated so they are stable across platforms and usable as keys.
 *
 * Within each folder, children follow the folder's manual order ({@link ORDER_FILE}) when present;
 * anything the order file doesn't mention falls back to the default folders-first, alphabetical
 * sort — so the tree is deterministic whether or not a folder has been hand-sorted (ADR 0005).
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  entryName,
  isDrawing,
  isIgnoredDirName,
  isNoteFile,
  type NoteFormatId,
  noteDisplayName,
  noteFormatOf,
  ORDER_FILE,
} from './paths.js';

export type TreeNodeType = 'folder' | 'note' | 'drawing';

export interface TreeNode {
  /** Folder name, or a note's filename without its note extension. */
  name: string;
  /** Vault-relative POSIX path: the directory for a folder, the file for a note. */
  path: string;
  type: TreeNodeType;
  /** Present on notes only: which on-disk format this note uses (ADR 0013). */
  format?: NoteFormatId;
  /** Present on folders only; ordered per {@link ORDER_FILE}, else folders-first then alphabetical. */
  children?: TreeNode[];
}

function byName(a: TreeNode, b: TreeNode): number {
  return a.name.localeCompare(b.name);
}

/** Read a folder's manual order, or null if it has none / the sidecar is unreadable or malformed. */
async function readOrder(absDir: string): Promise<string[] | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(absDir, ORDER_FILE), 'utf8'));
    if (Array.isArray(parsed) && parsed.every((n): n is string => typeof n === 'string')) {
      return parsed;
    }
  } catch {
    // Missing or malformed → no manual order; fall back to the default sort.
  }
  return null;
}

/**
 * Apply a folder's manual order: listed children first (in the file's order), then everything the
 * file omits in the default order. `children` must already be in default (folders-first/alpha) order
 * so unlisted items keep that fallback.
 */
function applyOrder(children: TreeNode[], order: string[] | null): TreeNode[] {
  if (!order || order.length === 0) return children;
  const rank = new Map(order.map((name, i) => [name, i]));
  const listed: TreeNode[] = [];
  const unlisted: TreeNode[] = [];
  for (const child of children) {
    (rank.has(entryName(child)) ? listed : unlisted).push(child);
  }
  listed.sort((a, b) => (rank.get(entryName(a)) ?? 0) - (rank.get(entryName(b)) ?? 0));
  return [...listed, ...unlisted];
}

async function listDir(absDir: string, relDir: string): Promise<TreeNode[]> {
  const entries = await readdir(absDir, { withFileTypes: true });
  const folders: TreeNode[] = [];
  const notes: TreeNode[] = [];

  for (const entry of entries) {
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      // Skip our internals, VCS/tool dot-dirs, and dependency folders at *any* depth — a Markdown
      // vault is often a project folder, and `node_modules` alone holds thousands of `.md` files.
      if (isIgnoredDirName(entry.name)) continue;
      folders.push({
        name: entry.name,
        path: relPath,
        type: 'folder',
        children: await listDir(join(absDir, entry.name), relPath),
      });
    } else if (entry.isFile() && isDrawing(relPath)) {
      notes.push({ name: noteDisplayName(entry.name), path: relPath, type: 'drawing' });
    } else if (entry.isFile() && isNoteFile(relPath)) {
      // Format comes from the file's own extension; a vault may hold both (ADR 0013).
      const format = noteFormatOf(entry.name);
      notes.push({
        name: noteDisplayName(entry.name),
        path: relPath,
        type: 'note',
        ...(format ? { format } : {}),
      });
    }
  }

  folders.sort(byName);
  notes.sort(byName);
  return applyOrder([...folders, ...notes], await readOrder(absDir));
}

/** Return the vault's folder/note hierarchy as a sorted, deterministic tree. */
export async function listTree(vaultRoot: string): Promise<TreeNode[]> {
  return listDir(vaultRoot, '');
}

/** Every note path in a tree, depth-first — the shared walk for indexing/export. */
export function collectNotePaths(nodes: TreeNode[], includeDrawings = false): string[] {
  const paths: string[] = [];
  const collect = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.type === 'note' || (includeDrawings && node.type === 'drawing'))
        paths.push(node.path);
      else if (node.children) collect(node.children);
    }
  };
  collect(nodes);
  return paths;
}
