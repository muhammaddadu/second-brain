/**
 * Ambient hook runtime (E13, [ADR 0014]): decide what a hook invocation should emit.
 *
 * **This module must stay cheap to load.** A hook runs on the client's schedule, several times a
 * session, and its startup cost is paid on the owner's latency. It therefore imports only `node:fs`,
 * `node:path`, and the pure ambient modules — never the vault/search layers, which pull in WASM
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

import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { captureDirective, sessionStartContext } from './ambient.js';
import type { HookEvent, HookOutcome } from './hooks.js';
import { NO_OUTCOME } from './hooks.js';
import { BRAIN_DIR, RULES_FILE, VAULT_MARKER_FILE } from './paths.js';
import { isWorthCapturing, renderSkeleton, sessionSkeleton } from './transcript.js';

/** The filesystem reads the runtime needs, injectable so tests need no real vault. */
export interface AmbientDeps {
  /** Resolve file text, or `null` when it does not exist / cannot be read. */
  readText: (absPath: string) => Promise<string | null>;
}

/** Read a file, mapping every failure to `null` — a hook must not throw on a missing file. */
export async function readTextOrNull(absPath: string): Promise<string | null> {
  try {
    return await readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

export const nodeAmbientDeps: AmbientDeps = { readText: readTextOrNull };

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
      const raw = await deps.readText(event.transcriptPath);
      if (!raw) return NO_OUTCOME;
      const skeleton = sessionSkeleton(raw);
      if (!isWorthCapturing(skeleton)) return NO_OUTCOME;
      return { effect: 'block', reason: captureDirective(rules, renderSkeleton(skeleton)) };
    }

    // `user-prompt` is recall, which needs the search index and so is handled by the surface that
    // owns index lifecycle. `session-end` has nothing to emit — the capture already happened at stop.
    default:
      return NO_OUTCOME;
  }
}
