/**
 * Ambient hook runtime (E13, [ADR 0014]): decide what a hook invocation should emit.
 *
 * **This module must stay cheap to load.** A hook runs on the client's schedule, several times a
 * session, and its startup cost is paid on the owner's latency. It therefore uses only Node built-ins
 * and lightweight ambient modules — never the vault/search layers, which pull in WASM
 * SQLite and BlockNote's converter ([ADR 0014] → Decision, sub-decision 1). `packages/core`'s barrel
 * pulls both, so a hook entrypoint must import this module by subpath, and the guard test in
 * `ambient-runtime.test.ts` fails if that ever regresses.
 *
 * Recall is deliberately *not* here: it needs the search index, so it is the one path that pays for
 * SQLite, and it lives with the surface that already owns index lifecycle.
 *
 * All filesystem access is injected via {@link AmbientDeps} so the decision logic is unit-testable
 * against an in-memory vault, per AGENTS.md's dependency-injection rule.
 *
 * [ADR 0014]: ../../../docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md
 */

import type { FileHandle } from 'node:fs/promises';
import { open, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { captureDirective, LESSON_GUIDANCE, sessionStartContext } from './ambient.js';
import type { HookEvent, HookOutcome } from './hooks.js';
import { NO_OUTCOME } from './hooks.js';
import { activeMemoryProject } from './memory-read.js';
import { BRAIN_DIR, RULES_FILE, VAULT_MARKER_FILE } from './paths.js';
import { isWorthCapturing, renderSkeleton, sessionSkeleton } from './transcript.js';

/**
 * How much of a transcript's **end** a capture pass reads.
 *
 * Session transcripts are unbounded and get genuinely large — 50 MB / ~10k lines is real, and a dozen
 * that size sit on an ordinary machine. Reading one whole cost ~190 ms and pushed the hook process to
 * ~330 MB RSS, **on every stop**. A bounded tail makes the cost constant in transcript size *and*
 * targets the right data: a capture directive is about what the session just did, so the most recent
 * turns are the relevant ones, and the live agent still has the full conversation in its own context —
 * this skeleton only grounds it.
 *
 * 4 MB is the measured knee against that 50 MB transcript (window → time, extracted prompts/files):
 * 1 MB → 6 ms, 2/15 · 2 MB → 10 ms, 2/24 · **4 MB → 16 ms, 5/31** · 8 MB → 17 ms, 5/31 (no gain,
 * 2× the memory) · 16 MB → 46 ms, 9/40 · 50 MB → 170 ms, 40/40. Widening past 4 MB buys little because
 * `tool_result` entries dominate the bytes while contributing nothing to the skeleton.
 */
const TRANSCRIPT_TAIL_BYTES = 4_000_000;

/** The filesystem reads the runtime needs, injectable so tests need no real vault. */
export interface AmbientDeps {
  memoryEnabled: (root: string, cwd: string | undefined) => Promise<boolean>;
  /** Resolve file text, or `null` when it does not exist / cannot be read. */
  readText: (absPath: string) => Promise<string | null>;
  /**
   * Resolve up to the last `maxBytes` of a file, starting at a line boundary, or `null` if unreadable.
   * Separate from {@link readText} because transcripts are the one input with no size bound.
   */
  readTail: (absPath: string, maxBytes: number) => Promise<string | null>;
}

/** Read a file, mapping every failure to `null` — a hook must not throw on a missing file. */
export async function readTextOrNull(absPath: string): Promise<string | null> {
  try {
    return await readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Read at most the last `maxBytes` of a file, discarding the leading partial line so the caller always
 * receives whole JSONL records. Returns the whole file when it is smaller than the window.
 */
export async function readTailOrNull(absPath: string, maxBytes: number): Promise<string | null> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(absPath, 'r');
    const { size } = await handle.stat();
    if (size <= maxBytes) return await handle.readFile('utf8');

    const buffer = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, size - maxBytes);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    // The window almost certainly starts mid-record; drop that fragment rather than fail to parse it.
    const firstBreak = text.indexOf('\n');
    return firstBreak === -1 ? '' : text.slice(firstBreak + 1);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export const nodeAmbientDeps: AmbientDeps = {
  memoryEnabled: async (root, cwd) => !!(await activeMemoryProject(root, cwd)),
  readText: readTextOrNull,
  readTail: readTailOrNull,
};

/**
 * How long a prompt-time recall may trust the search index without re-checking the vault for changes.
 *
 * Recall is a **read on the owner's critical path**: it runs before their prompt reaches the agent.
 * Measured on a 1000-note vault, `syncIndex` costs ~110 ms even when *nothing* has changed, against
 * ~6 ms for the search itself — so an unthrottled recall spends ~95% of its time re-proving the index
 * is current. Dropping the sync entirely is not an option: notes a capture pass wrote would never be
 * indexed, and recall would go quietly, permanently stale.
 *
 * Throttling turns "~110 ms every prompt" into "~110 ms at most once a minute". The cost is that a note
 * written in the last minute may not be recallable yet — acceptable for a derived index that is
 * rebuildable by construction, and invisible next to a session's own turn latency.
 */
export const RECALL_SYNC_TTL_MS = 60_000;

/** Where the last prompt-time sync is recorded — derived state, so it lives under `.brain`. */
function recallSyncMarkerPath(vaultRoot: string): string {
  return join(vaultRoot, BRAIN_DIR, 'recall-sync.json');
}

/**
 * Whether prompt-time recall should refresh the index now. True when no sync has been recorded, when
 * the marker is unreadable or malformed (fail toward correctness — a sync is only slow, never wrong),
 * or when the recorded time is older than `ttlMs`.
 */
export async function isRecallSyncDue(
  vaultRoot: string,
  now: number = Date.now(),
  ttlMs: number = RECALL_SYNC_TTL_MS,
): Promise<boolean> {
  const raw = await readTextOrNull(recallSyncMarkerPath(vaultRoot));
  if (!raw) return true;
  try {
    const { syncedAt } = JSON.parse(raw) as { syncedAt?: unknown };
    if (typeof syncedAt !== 'number' || !Number.isFinite(syncedAt)) return true;
    // A marker from the future (clock change) must not wedge recall into never syncing again.
    if (syncedAt > now) return true;
    return now - syncedAt >= ttlMs;
  } catch {
    return true;
  }
}

/** Record that recall refreshed the index. Best-effort: failing to write only costs an extra sync. */
export async function markRecallSynced(vaultRoot: string, now: number = Date.now()): Promise<void> {
  try {
    await writeFile(recallSyncMarkerPath(vaultRoot), JSON.stringify({ syncedAt: now }), 'utf8');
  } catch {
    // Ignored on purpose — see above.
  }
}

/**
 * Walk up from `startDir` looking for a vault marker (`.brain/vault.json`), so a hook fired from a
 * subdirectory of the vault still finds it. Returns the vault root, or `null` if there is none —
 * the common case for a session in a folder that is not a vault, where the hook must stay silent.
 */
export async function findVaultRoot(
  startDir: string,
  deps: AmbientDeps = nodeAmbientDeps,
): Promise<string | null> {
  let dir = resolve(startDir);
  // Bounded by reaching the filesystem root, where dirname(dir) === dir.
  for (;;) {
    if ((await deps.readText(join(dir, BRAIN_DIR, VAULT_MARKER_FILE))) !== null) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Resolve the vault a hook should act on: an explicit override (the `BRAIN_VAULT` env var) wins,
 * otherwise search upward from the client's reported working directory.
 */
export async function resolveHookVault(
  event: HookEvent,
  vaultOverride: string | undefined,
  deps: AmbientDeps = nodeAmbientDeps,
): Promise<string | null> {
  if (vaultOverride) return resolve(vaultOverride);
  if (!event.cwd) return null;
  return findVaultRoot(event.cwd, deps);
}

/**
 * Decide the outcome for one hook event.
 *
 * Silence is the default at every branch that cannot act: no vault, no transcript, or a session that
 * established nothing. Blocking a stop costs the owner latency and tokens, so it happens only when
 * {@link isWorthCapturing} says the session actually did something.
 */
export async function decideHookOutcome(
  event: HookEvent,
  vaultRoot: string | null,
  deps: AmbientDeps = nodeAmbientDeps,
): Promise<HookOutcome> {
  if (!vaultRoot) return NO_OUTCOME;

  const rules = (await deps.readText(join(vaultRoot, RULES_FILE))) ?? '';

  switch (event.kind) {
    case 'session-start':
      return { effect: 'inject', context: sessionStartContext(rules) };

    case 'stop': {
      if (!event.transcriptPath) return NO_OUTCOME;
      // Tail-read: bounded cost regardless of how large the session grew (see TRANSCRIPT_TAIL_BYTES).
      const raw = await deps.readTail(event.transcriptPath, TRANSCRIPT_TAIL_BYTES);
      if (!raw) return NO_OUTCOME;
      const skeleton = sessionSkeleton(raw);
      if (!isWorthCapturing(skeleton)) return NO_OUTCOME;
      const project = await deps.memoryEnabled(vaultRoot, event.cwd).catch(() => false);
      const directive = captureDirective(rules, renderSkeleton(skeleton));
      return {
        effect: 'block',
        reason: project
          ? `${directive}\n\nProject lessons are enabled. ${LESSON_GUIDANCE}`
          : directive,
      };
    }

    // `user-prompt` is recall, which needs the search index and so is handled by the surface that
    // owns index lifecycle. `session-end` has nothing to emit — the capture already happened at stop.
    default:
      return NO_OUTCOME;
  }
}
