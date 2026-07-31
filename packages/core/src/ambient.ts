/**
 * Ambient operation (E13, [ADR 0014]): the text that makes an agent use the vault *without being
 * told to*. Two layers live here, both pure so every surface renders identical wording:
 *
 * 1. {@link MCP_INSTRUCTIONS} — the MCP server's `instructions` field, injected into an agent's
 *    system prompt at connect time. This is the floor: it works with no hooks installed, and it is
 *    the only layer available to clients whose hook lifecycle we cannot reach.
 * 2. The capture/recall directives a hook injects, assembled from the owner's `RULES.md`
 *    ({@link captureDirective}, {@link recallContext}) — `RULES.md` is the *only* policy surface, so
 *    these functions take its text rather than reading any config of their own.
 *
 * Nothing here does I/O or talks to a model: the agent already in the owner's session does the
 * distilling, which is what keeps ambient capture inside PRD §4.1 (no new egress).
 *
 * [ADR 0014]: ../../../docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md
 */

import { AGENT_GUIDE_FILE, RULES_FILE } from './paths.js';

/**
 * The MCP server's `instructions`. Written as standing policy rather than a feature list, because a
 * description of capabilities does not change behaviour — Serena's contexts are imperative for the
 * same reason ([ADR 0014] → Context, layers 1–3).
 *
 * Deliberately short: it is spent from every agent's context window on every session, and it only
 * has to establish *when to reach for the vault*. The detail lives in the vault's own
 * `AGENTS.md`/`RULES.md`, which the agent is told to read.
 */
export const MCP_INSTRUCTIONS = `This is the owner's Second Brain — a durable vault of their notes, decisions, and context. It is not a scratchpad for this session; it is the record that outlives it.

Standing policy for this session:

1. **Search before you assume.** When the owner refers to a person, project, decision, preference, or piece of prior context, the vault likely already holds it. Call \`search\` (or \`recall\` from a note you have found) *before* asking the owner to repeat themselves or inferring an answer.
2. **Read the rules before you write.** \`${RULES_FILE}\` holds the owner's own conventions for where notes go and how they are written; \`${AGENT_GUIDE_FILE}\` holds the on-disk contract. Read both before your first write, not after.
3. **File what you learn.** When this session establishes something durable — a decision and its reasoning, a correction, a fact about how the owner works — write it into the vault under those rules. Prefer updating the note that already covers the topic over creating a near-duplicate; \`search\` first to find it.
4. **Do not capture everything.** Transient detail, this session's mechanics, and anything the owner marked private are not notes. A vault full of activity logs is worse than one with gaps.

The owner should not have to ask you to do any of the above.`;

/** How the vault's rules are framed when injected into a hook's context. */
const RULES_HEADING = `The owner's vault rules (${RULES_FILE}) — these govern what you capture and where it goes`;

/** Shown in place of the rules when the vault has no `RULES.md` yet, so the agent still has a policy. */
const RULES_FALLBACK = `This vault has no ${RULES_FILE} yet. Default policy: file durable decisions and facts as new notes at the vault root, titled after the topic, and tell the owner they can set conventions in ${RULES_FILE}.`;

/**
 * Wrap the owner's rules for injection, falling back to a stated default when the vault has none.
 * Kept separate so the fallback wording is defined once for every directive that needs rules.
 */
export function rulesSection(rules: string): string {
  const trimmed = rules.trim();
  if (!trimmed) return RULES_FALLBACK;
  return `${RULES_HEADING}:\n\n${trimmed}`;
}

/**
 * The context injected when a session starts: assert the vault's presence and hand over the rules
 * up front, so an agent that never calls a vault tool has still been told the policy.
 */
export function sessionStartContext(rules: string): string {
  return `${MCP_INSTRUCTIONS}\n\n---\n\n${rulesSection(rules)}`;
}

/**
 * The capture directive injected when an agent is about to finish. Phrased as the *reason* a stop was
 * blocked, which is the field every supported client surfaces back to the model
 * ([ADR 0014] → Decision).
 *
 * `skeleton` is the deterministic account of what the session touched — see `sessionSkeleton` — and
 * is included so the agent distils against facts rather than its own recollection.
 */
export function captureDirective(rules: string, skeleton: string): string {
  return `Before you finish: update the owner's Second Brain with anything durable this session established. The owner did not ask for this and should not have to.

${rulesSection(rules)}

What this session touched (for your reference — do not file this verbatim, it is not a note):

${skeleton}

Decide what is worth keeping — a decision and why, a correction, a durable fact about the owner or the work. Then \`search\` the vault for the note that already covers it and update that note; create one only if none exists. Skip anything transient, anything about this session's mechanics, and anything the rules above exclude. If nothing here is worth keeping, say so in one line and finish — capturing nothing is a valid outcome.`;
}
