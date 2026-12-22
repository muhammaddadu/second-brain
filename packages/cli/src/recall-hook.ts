/**
 * Prompt-time recall (E13 slice 4, [ADR 0014]) — the one hook path that legitimately pays for the
 * search index, which is why it lives in its own module: `run-hook.ts` reaches it via a **dynamic**
 * import, so a `session-start` or `stop` invocation never loads SQLite at all.
 *
 * Combines E4 hybrid results with locally matched, approved project lessons. The bounding and
 * wording of what gets injected are core's ({@link recallContext}), so this module is only I/O.
 *
 * [ADR 0014]: ../../../docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md
 */

import {
  DEFAULT_RECALL_BUDGET,
  hashNote,
  hybridSearch,
  indexPath,
  isRecallWorthwhile,
  loadVault,
  openSearchIndex,
  type RecallBudget,
  type RecallNote,
  recallContext,
  recallLessons,
  recallQueries,
  SNIPPET_CLOSE,
  SNIPPET_OPEN,
  searchProvider,
  syncIndex,
} from '@brain/core';
import { matchingNotes } from '@brain/core/ambient';
import { isRecallSyncDue, markRecallSynced } from '@brain/core/ambient-runtime';

/** Ask for more hits than the budget will render, since some get dropped for length. */
const SEARCH_LIMIT = 10;

/** Strip the index's snippet highlight markers — the agent gets prose, not markup. */
function plainSnippet(snippet: string): string {
  return snippet.split(SNIPPET_OPEN).join('').split(SNIPPET_CLOSE).join('');
}

/**
 * Search the vault for notes relevant to the owner's prompt and render them as injectable context, or
 * `null` when there is nothing worth injecting (prompt too short, no hits, everything over budget).
 *
 * Never throws: a failure here must not cost the owner their prompt, so the caller gets `null`.
 */
export async function recallForPrompt(
  vaultRoot: string,
  prompt: string,
  env: NodeJS.ProcessEnv,
  budget: RecallBudget = DEFAULT_RECALL_BUDGET,
  minimum = 75,
  cwd?: string,
): Promise<string | null> {
  // Whether the prompt is worth searching is core's rule (isRecallWorthwhile); the caller gates on
  // it before importing this module, and it is re-checked here so a direct caller cannot bypass it.
  if (!isRecallWorthwhile(prompt)) return null;

  const vault = await loadVault(vaultRoot).catch(() => null);
  if (!vault) return null;
  const contextWithLessons = async (notes: RecallNote[]) => {
    const lessons = await recallLessons(vault, cwd, prompt, minimum).catch(() => []);
    return recallContext([...lessons, ...notes], budget);
  };
  let index: ReturnType<typeof openSearchIndex> | null = null;
  try {
    index = openSearchIndex(indexPath(vault));
    // Keep the index current — but throttled. A no-op syncIndex costs ~110 ms on a 1000-note vault
    // against ~6 ms for the search, and this runs before the owner's prompt reaches the agent. Skipping
    // it outright would leave capture-written notes unindexed forever, so it runs at most once per TTL.
    if (await isRecallSyncDue(vaultRoot)) {
      await syncIndex(vault, index);
      await markRecallSynced(vaultRoot);
    }
    // Semantic search only when the owner configured a provider; keyword-only otherwise, which keeps
    // recall working offline and adds no egress (PRD §4.1).
    const provider = await searchProvider(vault, env);

    const queries = recallQueries(prompt, minimum);
    for (const [i, query] of queries.entries()) {
      // At most one provider request. Further attempts only widen the keyword query.

      const hits = await hybridSearch(index, query, i === 0 ? provider : null, SEARCH_LIMIT);
      const notes: RecallNote[] = hits.map((hit) => ({
        path: hit.path,
        title: hit.title,
        excerpt: plainSnippet(hit.snippet),
      }));
      // The TTL may leave stale search results. Never put deleted or edited text in an agent prompt.
      const fresh: RecallNote[] = [];
      for (const note of matchingNotes(prompt, notes, minimum)) {
        const live = await hashNote(vault, note.path).catch(() => null);
        if (live && live === index.storedHash(note.path)) fresh.push(note);
      }
      const context = fresh.length ? await contextWithLessons(fresh) : null;
      if (context) return context;
    }
    return contextWithLessons([]);
  } catch {
    // A broken search index must not disable local project lessons.
    return contextWithLessons([]);
  } finally {
    index?.close();
  }
}
