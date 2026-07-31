/**
 * Agent-client hook adapters (E13, [ADR 0014]): one internal event model, one adapter per client.
 *
 * Hook payloads and response schemas belong to the clients, are unversioned, and change without
 * notice — so this module is the *only* place a client's field names appear. Everything above it
 * ({@link HookEvent}, the response builders) is client-agnostic, which is what keeps the ambient
 * layer from becoming three parallel implementations ([ADR 0014] → Decision, sub-decision 2).
 *
 * Two rules hold throughout, both because a hook runs inside the owner's session:
 *  - **Never throw on a payload.** An unrecognised shape yields `null` and the caller stays silent.
 *    A hook that crashes takes the session with it.
 *  - **Silence is the safe response.** Emitting nothing leaves the client's default behaviour intact,
 *    so every "I don't know what this is" path emits nothing rather than guessing.
 *
 * [ADR 0014]: ../../../docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md
 */

/** Clients whose hook lifecycle we adapt. Support is per client *and per half* — see E13's matrix. */
export const HOOK_CLIENTS = ['claude-code', 'codex', 'cursor'] as const;
export type HookClient = (typeof HOOK_CLIENTS)[number];

/**
 * The lifecycle moments ambient operation needs, named for what we do at them rather than for any
 * one client's event names (which differ: `UserPromptSubmit` vs `beforeSubmitPrompt`).
 */
export const HOOK_EVENT_KINDS = ['session-start', 'user-prompt', 'stop', 'session-end'] as const;
export type HookEventKind = (typeof HOOK_EVENT_KINDS)[number];

/** A client's hook invocation, normalised. Every field beyond `kind`/`client` may be absent. */
export interface HookEvent {
  kind: HookEventKind;
  client: HookClient;
  // Explicitly `| undefined` as well as optional: under `exactOptionalPropertyTypes` an adapter
  // cannot assign a possibly-absent field to a plain `?:` property, and every one of these is
  // possibly-absent by design — clients differ in what they send.
  /** The client's session identifier, when it supplies one — used to scope per-session state. */
  sessionId?: string | undefined;
  /** Working directory the client reports, the starting point for finding the vault. */
  cwd?: string | undefined;
  /** Absolute path to the session transcript, when the client supplies one. */
  transcriptPath?: string | undefined;
  /** The owner's prompt text — only on `user-prompt`, and only where the client includes it. */
  userPrompt?: string | undefined;
}

/** What a handler wants to happen. Rendered per client by {@link renderHookResponse}. */
export type HookOutcome =
  /** Emit nothing — leave the client's default behaviour untouched. */
  | { effect: 'none' }
  /** Add text to the agent's context without a user turn. */
  | { effect: 'inject'; context: string }
  /** Stop the agent from finishing, handing it `reason` as feedback. */
  | { effect: 'block'; reason: string };

export const NO_OUTCOME: HookOutcome = { effect: 'none' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Read a string field, tolerating snake_case/camelCase spellings of the same field. */
function str(source: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/**
 * Claude Code's event names, mapped to our kinds. Sourced from the official `plugin-dev`
 * `hook-development` skill; `transcript_path`, `session_id`, `cwd`, and `hook_event_name` are
 * documented as fields common to *every* event.
 */
const CLAUDE_CODE_EVENTS: Record<string, HookEventKind> = {
  SessionStart: 'session-start',
  UserPromptSubmit: 'user-prompt',
  Stop: 'stop',
  SessionEnd: 'session-end',
};

/**
 * Cursor's event names (1.7+, `.cursor/hooks.json`), mapped to our kinds.
 *
 * Cursor is the weak client: its prompt-modification path is reported to accept a change and then
 * discard it before the model sees it, and its CLI is reported not to emit every configured event.
 * The mapping is here so `stop` (capture) can be wired and tested; recall on Cursor is not claimed
 * until a test proves injection actually lands ([ADR 0014] → Consequences).
 */
const CURSOR_EVENTS: Record<string, HookEventKind> = {
  beforeSubmitPrompt: 'user-prompt',
  stop: 'stop',
};

/** Per-client event-name tables. Codex is absent deliberately — see {@link parseHookPayload}. */
const EVENT_TABLES: Partial<Record<HookClient, Record<string, HookEventKind>>> = {
  'claude-code': CLAUDE_CODE_EVENTS,
  cursor: CURSOR_EVENTS,
};

/**
 * Normalise a client's raw stdin payload into a {@link HookEvent}, or `null` when the payload is
 * not something we handle — unknown client, unrecognised event name, malformed JSON-parsed value.
 *
 * `kindHint` lets the caller name the kind explicitly (the entrypoint knows which subcommand it is),
 * which is what makes this work for clients that do not put their event name in the payload at all.
 *
 * Codex has no entry in {@link EVENT_TABLES}: its payload shape has not been verified against a real
 * invocation, and inventing one would produce a handler that silently never matches. It therefore
 * resolves only via `kindHint`, and E13's capability matrix stays unticked for it until fixtures exist.
 */
export function parseHookPayload(
  client: HookClient,
  raw: unknown,
  kindHint?: HookEventKind,
): HookEvent | null {
  if (!isRecord(raw)) return null;

  const named = str(raw, 'hook_event_name', 'hookEventName', 'event', 'eventName');
  const table = EVENT_TABLES[client];
  const kind = (named && table ? table[named] : undefined) ?? kindHint;
  if (!kind) return null;

  return {
    kind,
    client,
    sessionId: str(raw, 'session_id', 'sessionId', 'conversation_id', 'conversationId'),
    cwd: str(raw, 'cwd', 'workspace_root', 'workspaceRoot', 'workspaceRoots'),
    transcriptPath: str(raw, 'transcript_path', 'transcriptPath'),
    userPrompt: str(raw, 'user_prompt', 'userPrompt', 'prompt'),
  };
}

/** Parse a raw stdin string; invalid JSON is "not for us", not an error. */
export function parseHookStdin(
  client: HookClient,
  stdin: string,
  kindHint?: HookEventKind,
): HookEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdin);
  } catch {
    return null;
  }
  return parseHookPayload(client, parsed, kindHint);
}

/** Claude Code's `hookSpecificOutput.hookEventName` values, by kind. */
const CLAUDE_CODE_OUTPUT_NAMES: Partial<Record<HookEventKind, string>> = {
  'session-start': 'SessionStart',
  'user-prompt': 'UserPromptSubmit',
};

/**
 * Render an outcome as the JSON a client expects on stdout, or `null` to print nothing.
 *
 * Only Claude Code's schemas are verified (official `hook-development` skill): context injection via
 * `hookSpecificOutput.additionalContext`, and stop-blocking via `{decision, reason}`. For any other
 * client we emit the `{decision, reason}` form for a block — the shape Cursor's docs describe — and
 * decline to guess at an injection schema, because a wrong guess is indistinguishable from a working
 * hook that never steers.
 */
export function renderHookResponse(event: HookEvent, outcome: HookOutcome): string | null {
  if (outcome.effect === 'none') return null;

  if (outcome.effect === 'block') {
    return JSON.stringify({ decision: 'block', reason: outcome.reason });
  }

  // Injection: Claude Code only, for now.
  if (event.client === 'claude-code') {
    const hookEventName = CLAUDE_CODE_OUTPUT_NAMES[event.kind];
    if (!hookEventName) return null;
    return JSON.stringify({
      hookSpecificOutput: { hookEventName, additionalContext: outcome.context },
    });
  }
  return null;
}

/** True when a client's injection schema is verified, so callers can report capability honestly. */
export function supportsInjection(client: HookClient): boolean {
  return client === 'claude-code';
}
