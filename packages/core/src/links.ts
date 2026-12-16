/**
 * Vault-wide wikilink relationships (ADR 0010) — derived by reading the notes, never stored: which
 * note links to which, plus the reverse (backlinks), and any targets that don't resolve. Feeds the
 * backlinks panel and the knowledge-graph link edges. Rebuildable from the files at any time.
 *
 * This reads *every* note in the vault, so it uses the format registry's cheap text read rather than
 * building each note's block document — wikilinks are plain text either way (ADR 0010), and on a
 * Markdown vault the difference is what keeps opening a note from stalling the app (see LEARNINGS).
 */
import { collectNotePaths, listTree } from './tree.js';
import { readNoteText, type Vault } from './vault.js';
import { type NoteRef, resolveWikilink, wikilinkTargets } from './wikilinks.js';

/** A resolved link between two notes (vault paths). */
export interface VaultLink {
  from: string;
  to: string;
}

export interface VaultLinks {
  /** Every resolved note→note link. */
  links: VaultLink[];
  /** Links whose target matched no (unique) note — for surfacing "create it?" affordances. */
  unresolved: Array<{ from: string; target: string }>;
  /** All notes with titles, so callers can render refs without re-reading. */
  notes: NoteRef[];
}

async function linkData(vault: Vault, path: string) {
  try {
    const { meta, text } = await readNoteText(vault, path);
    return {
      path,
      title: typeof meta.title === 'string' ? meta.title : undefined,
      targets: wikilinkTargets(text),
    };
  } catch {
    return null;
  }
}

/** Cache only titles and raw targets. A rename can change the resolution of unchanged notes. */
export function createLinkReader(vault: Vault) {
  const entries = new Map<string, ReturnType<typeof linkData>>();
  return {
    invalidate(paths?: readonly string[]) {
      if (!paths) entries.clear();
      else for (const path of paths) entries.delete(path);
    },
    async collect(paths?: readonly string[]): Promise<VaultLinks> {
      const notes: NoteRef[] = [];
      const targetsByNote: Array<{ from: string; targets: string[] }> = [];
      for (const path of paths ?? collectNotePaths(await listTree(vault.root))) {
        const pending = entries.get(path) ?? linkData(vault, path);
        entries.set(path, pending);
        const note = await pending;
        if (!note) continue;
        notes.push({ path, title: note.title });
        targetsByNote.push({ from: path, targets: note.targets });
      }
      return resolveLinks(notes, targetsByNote);
    },
  };
}
export function collectVaultLinks(vault: Vault): Promise<VaultLinks> {
  return createLinkReader(vault).collect();
}

function resolveLinks(
  notes: NoteRef[],
  targetsByNote: Array<{ from: string; targets: string[] }>,
): VaultLinks {
  const links: VaultLink[] = [];
  const unresolved: Array<{ from: string; target: string }> = [];
  for (const { from, targets } of targetsByNote) {
    for (const target of targets) {
      const to = resolveWikilink(target, notes);
      if (to && to !== from) links.push({ from, to });
      else if (!to) unresolved.push({ from, target });
    }
  }
  return { links, unresolved, notes };
}

/** Notes that link *to* `notePath` (its backlinks), with titles, sorted by path. */
export async function getBacklinks(vault: Vault, notePath: string): Promise<NoteRef[]> {
  return backlinksFromLinks(await collectVaultLinks(vault), notePath);
}

/** Reuse a shared link snapshot when the graph and backlinks are requested together. */
export function backlinksFromLinks({ links, notes }: VaultLinks, notePath: string): NoteRef[] {
  const titleOf = new Map(notes.map((n) => [n.path, n.title]));
  const sources = new Set(links.filter((l) => l.to === notePath).map((l) => l.from));
  return [...sources].sort().map((path) => ({ path, title: titleOf.get(path) }));
}
