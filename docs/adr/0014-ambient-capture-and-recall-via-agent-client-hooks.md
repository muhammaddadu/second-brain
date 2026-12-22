# 0014. Keep the vault current from agent-client hooks that inject `RULES.md` and let the live agent write

**Status:** accepted
**Date:** 2026-07-31
**Deciders:** Muhammad Dadu (owner)

## Context

[ADR 0009](0009-agent-guide-and-installable-skill.md) made the vault self-describing to agents: a maintained in-vault `AGENTS.md`, an installable skill, and `RULES.md` for the owner's own conventions. [E6](../product/epics/E6-mcp-rules.md) exposed the vault over MCP, [E5](../product/epics/E5-cli.md) over the `brain` CLI, [E11](../product/epics/E11-multi-hop-recall.md) added multi-hop recall. Every one of those is a **capability**: it answers "can an agent update the vault?" with yes.

None of them answers **"will it?"** Today the owner must say *use second-brain* in each session, and say it again when the agent drifts. Capability without invocation means the vault is only as current as the owner's discipline in remembering to mention it — which is precisely the manual bookkeeping the product exists to remove. The vault's premise is that agents keep it current; in practice the owner keeps the agents current about the vault.

The forcing observation is that this problem is already solved next door. Serena, an MCP server for code intelligence, faces the identical failure mode — agents prefer their built-in `Read`/`Grep` over its superior symbolic tools — and it does *not* solve it by writing better tool descriptions alone. Reading its installed source (`serena/hooks.py`, `resources/config/contexts/claude-code.yml`) shows four stacked layers:

1. The MCP server's `instructions` field, injected into the system prompt at connect time.
2. A second, much longer policy prompt returned as the *result* of an `initial_instructions` tool — including a section titled "Disallowed reasoning" that pre-empts the excuses a model makes for ignoring the policy.
3. Tool descriptions written as imperatives ("call this tool immediately after you are given your task").
4. **Client hooks** — a separate `serena-hooks` entrypoint wired to `SessionStart`, `PreToolUse`, and `SessionEnd`. `SessionStart` injects `additionalContext` with no user turn. `PreToolUse` counts consecutive non-symbolic tool calls, persisting counters per session, and at threshold returns `permissionDecision: "deny"` with a `permissionDecisionReason` that the model reads as feedback and acts on. It is rate-limited to one nudge per 120 s so it steers without nagging.

Layer 4 is the one that changes behaviour deterministically, because it runs whether or not the model felt like cooperating. Notably, Serena never reads the conversation: `grep -c transcript hooks.py` is `0`. It watches the *tool-call stream* and vetoes.

That last detail is where our problem diverges from Serena's. Serena wants to change *how* an agent reads code, which the tool stream fully reveals. We want to capture *what was decided*, which it does not — decisions live in the prose. Every Claude Code hook payload carries `transcript_path` as a **common field** alongside `session_id`, `cwd`, `permission_mode`, and `hook_event_name` — not only the session-ending events (per the official `plugin-dev` `hook-development` skill; the transcripts are confirmed present under `~/.claude/projects/<slug>/*.jsonl`). So the material is reachable from any event; Serena simply has no use for it.

What must be decided is **where the judgment lives** — who reads the session, decides what is worth a note, and writes it — and **how far a hook may go** in writing to notes the owner authored, given the standing rule that destructive operations must be recoverable (AGENTS.md → Architecture Rules; [ADR 0002](0002-vault-concurrency-atomic-write-rename.md)).

## Decision Drivers

1. **Zero-instruction operation.** The owner must never have to mention the vault. Anything that still needs a reminder has failed the only requirement that matters here.
2. **The owner's `RULES.md` is the policy.** Capture behaviour must be governed by the file the owner already edits, not by logic compiled into a binary. A second place to configure capture is a second place to keep in sync.
3. **Local-first, no new egress.** [PRD §4.1](../product/prd.md#4-non-functional-requirements): content leaves the machine only via an explicitly configured, opt-in provider. A capture mechanism must not quietly introduce a second one.
4. **Recoverable writes.** Unattended writes are acceptable only where trash, atomic write-then-rename, and the conflict guard already make them reversible.
5. **One implementation in core; surfaces stay thin.** Hook handlers are a fourth surface and must not become a fourth home for vault logic.
6. **Hook latency is a per-tool-call cost.** A handler on `PreToolUse` runs many times a minute. Startup cost is the design constraint, not throughput.
7. **Client-portable.** The vault's value is that *any* agent can use it. A mechanism that only works in one CLI narrows the product's premise.

## Options Considered

### Option 1: Status quo — capability plus documentation

Keep `AGENTS.md`, `RULES.md`, the skill, and MCP tools; rely on the owner to invoke them.

- Good: nothing to build, nothing new to break, no unattended writes, zero new attack surface or privacy question.
- Good: the owner retains total control over what enters the vault, which is the safest possible posture for a memory system.
- Bad: fails driver 1 outright — this *is* the problem being solved.
- Bad: the failure is silent and compounding. A session the owner forgot to mention leaves no trace, so the vault's gaps are invisible precisely where they matter.

### Option 2: Strengthen the prompt layers only (Serena layers 1–3, no hooks)

Add an `instructions` string to the MCP server, rewrite tool descriptions as imperatives with trigger conditions, and add a "disallowed reasoning" section to the in-vault `AGENTS.md`.

- Good: genuinely cheap — one string in [server.ts](../../packages/mcp/src/server.ts) plus description edits, no new package, no new process, no client-specific code. Client-portable for free, satisfying driver 7 better than any other option.
- Good: it *is* most of what Serena does, and it demonstrably moves model behaviour; it should be done regardless of what else is chosen.
- Bad: advisory only. Every layer is a request the model may decline, and declining is invisible — the same silent failure as option 1, just less often.
- Bad: fires only when the MCP server is connected *and* the model chooses to call something. It cannot act at session end, which is exactly when a session's decisions are known and about to be lost.

### Option 3: Hooks observe and inject; the live agent does the writing

Ship hook handlers per client. `SessionStart` injects the vault's identity and `RULES.md` digest as `additionalContext`. `UserPromptSubmit` runs a hybrid search on the prompt text and injects matching notes. `Stop` returns a block decision whose reason carries the owner's capture rules, directing the agent that just did the work to file its notes before finishing. Writing goes through core's existing mutations.

- Good: satisfies driver 1 deterministically — hooks fire on the client's schedule, not the model's inclination.
- Good: satisfies drivers 2 and 3 exactly. The policy text *is* `RULES.md`, read from disk at hook time; and no content leaves the machine that the client was not already sending, because the agent doing the distillation is the one already in the conversation.
- Good: the distilling agent has full context — it read the files, ran the commands, and knows which fork was taken and why. No re-derivation from a transcript.
- Bad: it hijacks the end of every session. A blocked `Stop` costs latency and tokens on turns where there was nothing worth capturing, and the rate-limiting discipline Serena needed for a 120 s nudge window is harder to tune for a once-per-session gate.
- Bad: the agent grades its own homework. It decides what was significant about work it just performed, which is exactly the judgment it is worst positioned to make objectively.
- Bad: capture quality is the client's model's quality, and varies per client and per session with no way to hold it constant.

### Option 4: Hooks trigger a background headless distiller

The hook spawns a detached `brain capture --transcript <path>` that runs its own headless agent against the transcript with `RULES.md` as its prompt.

- Good: does not perturb the live session at all — no added latency, no blocked `Stop`, no interference with the owner's turn.
- Good: an independent reader is a better judge of salience than the author, and the distiller's model, prompt, and budget can be fixed and tuned once instead of varying per client.
- Bad: fails driver 3. Core would need its own model credentials and would ship whole transcripts — including material from outside the vault — to a provider. That is a *second* egress path, configured separately from the embedding provider, and it would be the first thing in this codebase to send conversation content anywhere.
- Bad: pays twice for context the live agent already had, and the transcript JSONL is an undocumented client-internal format that we would be parsing as a hard dependency.

### Option 5: Deterministic transcript parsing, no model in the loop

Core extracts a structured session record — files touched, commands run, explicitly marked decisions — with pure functions, and writes it as a note.

- Good: fully offline, fully testable, no egress, no model cost, no quality variance. The most architecturally honest option: pure functions with colocated tests, exactly the shape AGENTS.md asks for.
- Good: always produces *something*, so a session can never silently vanish.
- Bad: cannot judge salience. It records that eight files changed and forty commands ran, not that we chose hooks over a daemon because of egress. It captures activity; the value is in the insight.
- Bad: a vault filling with activity logs is worse than a vault with gaps — it makes search noisier and buries the notes the owner wrote by hand.

### Option 6: Prompt-based hooks — no process at all

Claude Code supports hooks of `"type": "prompt"` on `Stop`, `SubagentStop`, `UserPromptSubmit`, and `PreToolUse`: the hook body *is* a natural-language prompt the client evaluates itself, returning `{"decision": "approve"|"block", "reason": …}`. The capture gate becomes a sentence in `hooks.json` rather than an executable.

- Good: the best possible answer to driver 6 — there is no process to start, so no startup cost on any event, and nothing to keep fast.
- Good: nothing to install beyond config, nothing to version, no payload parsing to drift, and the salience judgment ("is anything here worth a note?") is exactly the kind of fuzzy call a prompt is good at.
- Bad: a static string in a config file cannot carry *data* known only at hook time. It cannot inject the current contents of `RULES.md`, and it certainly cannot inject search results — so it fails driver 2 for capture and is useless for recall, which is entirely about supplying retrieved notes.
- Bad: prompt hooks are a Claude Code feature. Building the mechanism on them fails driver 7 outright.

## Decision

**Adopt option 3.** Ship hook handlers per client that read the owner's `RULES.md` at hook time and inject it as policy, and let the agent already in the session do the reading and writing through core. Also do option 2 unconditionally — it is nearly free, it is the only layer that works when hooks are not installed, and Serena's own design stacks it underneath its hooks rather than choosing between them.

Two sub-decisions follow from the drivers:

- **Hook handlers ship as a separate lightweight entrypoint** (`brain-hook`) alongside `brain` in [packages/cli](../../packages/cli), not as `brain` subcommands. Driver 6 is the reason and Serena set the precedent for the same reason: it split `serena-hooks` from `serena` explicitly to keep startup fast, and its handler module avoids importing the rest of the package. A `PreToolUse` handler that pays WASM SQLite initialisation on every tool call is unusable, so the handler must be able to answer the common cases — session state, `RULES.md` digest — without opening the index at all.
- **Hook payload parsing is client-agnostic in core.** Core owns one internal hook-event model and a per-client adapter that maps a client's payload shape onto it; the entrypoint stays a thin dispatch. This is Serena's `HookClient` enum generalised, and it is what keeps driver 5 true with three clients instead of one.

**Writes auto-file directly into the vault** — the capture agent may append to the best existing note, not only create new ones in an inbox. The owner chose this explicitly over a staging queue. Driver 4 is satisfied by mechanisms already shipped rather than by a review gate: trash for deletes, atomic write-then-rename ([ADR 0002](0002-vault-concurrency-atomic-write-rename.md)), and the E3 conflict guard preventing clobbering of an open note. This is the most consequential choice in this ADR and the one most likely to be revisited; see Consequences.

### Why the others lost

**Option 1** loses to driver 1 by definition. **Option 2** loses as a *complete* answer because advisory layers cannot fire at session end — but it wins on drivers 6 and 7 and is therefore adopted as the floor beneath option 3, not rejected. **Option 4** loses on driver 3, which is close to inviolable here: introducing a second egress path, carrying transcripts rather than note content, to satisfy a convenience requirement is the wrong trade for a local-first product, and it loses even though it is the better answer on session-independence and judgment quality. **Option 6** loses on driver 2 — the whole point is that the owner's `RULES.md` governs capture, and a static config string cannot carry it — and on driver 7, being Claude-Code-only. It is nonetheless the cheapest possible implementation of the *salience gate specifically*, which needs judgment and no data, so E13 should measure a prompt hook against the command-hook gate before settling; if it wins there, the composition is a prompt hook deciding *whether* to capture and a command hook supplying *what to capture with*. **Option 5** loses on value — it is the cheapest and safest option and it does not solve the problem, because activity is not insight. Its skeleton-extraction functions remain worth building as the deterministic input the capture agent reasons *over*, and E13 keeps them in scope for that reason.

## Consequences

**Easier**

- The vault stays current without the owner mentioning it, which is the point.
- Capture behaviour is tuned by editing `RULES.md` — no rebuild, no settings surface, and the owner's existing rules file gains a second job it is already shaped for.
- Auto-recall on `UserPromptSubmit` makes the vault useful in sessions that never call an MCP tool, which is most of them.

**Harder / new obligations**

- **Unattended writes to notes the owner authored.** Recoverability rests on trash, atomic rename, and the conflict guard; there is no review step.

  > **Correction (2026-08-05, during implementation).** The sentence above overstates the safety net, and this record is left standing with the correction attached rather than edited. **The E3 conflict guard does not apply to capture writes.** The guard is `updateNoteBlocksGuarded`, and it is wired only to the desktop editor's IPC; MCP's `update_note` and the `brain` CLI call the unguarded `updateNoteBlocks`, because an agent has no `baseHash` to compare against. Captures therefore land **last-writer-wins per note** — as [agent-integration](../guides/agent-integration.md) already documented for agent writes generally, a fact this ADR failed to carry over to the specific risk it named as most consequential.
  >
  > What actually protects a capture: writes are **atomic** ([ADR 0002](0002-vault-concurrency-atomic-write-rename.md)), so a note is never torn or half-written; deletes go to **trash**, so a wrong one is recoverable; and the desktop app's watcher surfaces external changes to a note the owner has open. What is *not* protected: a capture that overwrites an edit the owner made seconds earlier loses that edit, with no error and no conflict. Pinned by executable tests in `packages/mcp/src/server.test.ts` → "what protects an unattended capture write".
  >
  > This does not reverse the decision — the owner chose direct auto-filing over inbox-staging with the risk stated — but it makes the risk larger than recorded, and it strengthens the "Revisit if" trigger below. A bad capture pass can degrade a hand-written note, and the owner will find out by reading it later. This is the accepted risk of the chosen write policy.
- **Three unversioned third-party contracts.** Hook payload shapes, event names, and response schemas belong to Claude Code, Codex, and Cursor, and they change without notice. Each client needs its own fixture-based tests, and a payload drift fails *silently* — a handler that stops matching a field simply stops steering, and the vault quietly goes stale again. Contract tests must assert on the injected output, not just on parsing.
- **Client capability is not uniform, and Cursor is the weak one.** Cursor has hooks (1.7+, `.cursor/hooks.json`, `beforeSubmitPrompt` … `stop`), but its prompt-injection path is reported to accept a modified prompt and then silently discard it before the model sees it, and its CLI is reported not to emit every configured event. Recall on Cursor may be undeliverable through the documented mechanism. Ambient support must therefore be published **per client and per half** — capture and recall assessed separately — never as one "supported" flag. Serena, which does this professionally, ships adapters for Claude Code, Codex, VS Code, and CodeBuddy and notably *not* Cursor; that is evidence about cost, not an oversight.
- **Hooks load at session start.** Installing or changing hook wiring does not affect a running session, so the install command's success is not observable until the client restarts. The install path must say so or it will read as broken.
- **A capture pass costs tokens and latency at every session end**, including sessions with nothing to capture, and the gate needs a cheap "nothing happened" path or it becomes something the owner disables.
- **Capture quality is not ours.** It varies by client and model, and a regression in a client's model looks like a regression in the product.
- **Privacy scope widens in kind, not in destination.** No new provider is contacted, but the agent is now directed to distil conversation material into files on disk — including material from outside the vault. `RULES.md` becomes the place where the owner states what must *not* be captured, and that responsibility needs to be documented, not assumed.
- **A fourth surface.** Every vault capability now has four homes to consider (desktop, CLI, MCP, hooks), and driver 5 has to be defended in review rather than by structure alone.

**Revisit if**

- A capture pass damages a hand-authored note in a way trash does not make painless to undo → move to inbox-staged writes with owner promotion, which was the rejected alternative and remains the fallback. **Given the correction above, this is the most likely trigger to fire:** there is no conflict detection on the capture path, so the failure mode is a silently lost owner edit rather than a visibly damaged note. A narrower fix, if inbox-staging is too heavy, is to give the capture path a guarded read-modify-write of its own (hash the note when the directive is issued, refuse the write if it changed) — that keeps direct filing while closing the window.
- Hook payload drift breaks a client more than once, or a client removes the ability to inject context → fall back to option 2's prompt layers for that client and document it as degraded.
- A local model becomes good enough and cheap enough to distil transcripts on-device → option 4's egress objection dissolves, and a background distiller becomes strictly better than blocking `Stop`.
- Owners start disabling the `Stop` gate → the salience threshold is wrong, not the mechanism; tune what counts as capture-worthy before touching the architecture.

## Update for 0.3.4 (2026-12-22)

The desktop, CLI and MCP now coordinate note commits with an independent SQLite writer lock. CLI and MCP updates must supply the revision read by the agent. The earlier limitation for headless updates still applies to older clients and direct file writers. See [editing existing notes](../guides/agent-integration.md#editing-existing-notes-from-034).
