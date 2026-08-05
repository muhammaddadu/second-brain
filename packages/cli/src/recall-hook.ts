/**
 * Prompt-time recall (E13 slice 4, [ADR 0014]) — the one hook path that legitimately pays for the
 * search index, which is why it lives in its own module: `run-hook.ts` reaches it via a **dynamic**
 * import, so a `session-start` or `stop` invocation never loads SQLite at all.
 *
 * Reuses E4's hybrid search and nothing else: there is no second retrieval path. The bounding and
 * wording of what gets injected are core's ({@link recallContext}), so this module is only I/O.
 *
 * [ADR 0014]: ../../../docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md
 */

import {
  DEFAULT_RECALL_BUDGET,
  embeddingAdapterFromEnv,
  hybridSearch,
  indexPath,
  isRecallWorthwhile,
  loadVault,
  openSearchIndex,
  type RecallBudget,
  type RecallNote,
  recallContext,
  recallQueries,
  SNIPPET_CLOSE,
  SNIPPET_OPEN,
  syncIndex,
} from '@brain/core';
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
): Promise<string | null> {
  // Whether the prompt is worth searching is core's rule (isRecallWorthwhile); the caller gates on
  // it before importing this module, and it is re-checked here so a direct caller cannot bypass it.
  if (!isRecallWorthwhile(prompt)) return null;

  let index: ReturnType<typeof openSearchIndex> | null = null;
  try {
    const vault = await loadVault(vaultRoot);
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
    const provider = await embeddingAdapterFromEnv(env);

    // The keyword index ANDs every term, so try progressively wider queries and take the first that
    // returns anything. Without this, a whole-sentence prompt matches nothing at all.
    let hits: Awaited<ReturnType<typeof hybridSearch>> = [];
    for (const query of recallQueries(prompt)) {
      hits = await hybridSearch(index, query, provider, SEARCH_LIMIT);
      if (hits.length > 0) break;
    }
    const notes: RecallNote[] = hits.map((hit) => ({
      path: hit.path,
      title: hit.title,
      excerpt: plainSnippet(hit.snippet),
    }));
    return recallContext(notes, budget);
  } catch {
    return null;
  } finally {
    index?.close();
  }
}
