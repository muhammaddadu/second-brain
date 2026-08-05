# E13 — Ambient capture & recall

> **This doc owns:** the acceptance state of hook-driven ambient capture and recall. **Index:** [epics](index.md). **Decision & rationale:** [ADR 0014](../../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md); **agent usage:** [agent-integration](../../guides/agent-integration.md). Graduated from [E10](E10-deeper-memory-semantics.md) theme 4.

**Status:** Capture + recall shipped (2026-08-05); see remaining unchecked criteria · **Depends on:** E4 (search), E6 (MCP + `RULES.md`), E9 (wikilinks), E11 (recall) · **PRD:** [§3.9 Ambient operation](../prd.md#39-ambient-operation) (open questions: [§7.6](../prd.md#7-open-questions))

## Goal

The owner never says *use second-brain*. Agent-client hooks inject the vault's `RULES.md` as capture policy on the client's schedule, so the agent already in the session recalls relevant notes before answering and files what it learned before finishing — writing through core, directly into the owner's folder structure.

Two halves, sequenced: **capture** (the stated pain) then **recall** (cheaper, and makes capture pay off).

## Deliverables

- **Core** — one client-agnostic hook-event model plus per-client payload adapters; `RULES.md` digest assembly; deterministic session-skeleton extraction (files touched, commands run) as the input the capture agent reasons over; a cheap "nothing happened" predicate. All pure functions with colocated tests.
- **`brain-hook`** — a second lightweight entrypoint in [packages/cli](../../../packages/cli) alongside `brain`, with subcommands per hook event. Must answer session-state and `RULES.md` cases **without opening the SQLite index** ([ADR 0014](../../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md) driver 6).
- **Client adapters** — Claude Code, Codex, Cursor. Fixture-based contract tests per client, and a published capability matrix (below) rather than a single "supported" flag.
- **MCP prompt layers** (the floor beneath hooks, works when hooks are absent) — an `instructions` string on the server in [server.ts](../../../packages/mcp/src/server.ts) and imperative, trigger-stating tool descriptions.
- **Install path** — a command that writes the hook wiring into each client's config, and reports what it changed.
- **Docs** — this epic; ADR 0014; agent-integration (ambient section + how `RULES.md` governs capture, including how to state what must *not* be captured); E10 theme 4 marked graduated.

## Client capability matrix

Support is per client **and per half**. Fill this in from tests, not from vendor docs — every row is a claim a contract test must prove.

| Client | Hook config | Capture (session end) | Recall (prompt-time injection) | Notes |
|--------|-------------|----------------------|-------------------------------|-------|
| Claude Code | `settings.json` / plugin `hooks.json` | `Stop` → `{"decision":"block","reason":…}` ✅ tested | `UserPromptSubmit` → `additionalContext` ✅ tested | Reference implementation. Also supports `"type":"prompt"` hooks — measure the salience gate against one ([ADR 0014](../../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md) option 6). |
| Codex | per client docs | works via subcommand | not wired | **Payload shape unverified.** No event table shipped: the kind comes from the subcommand, so a real payload naming its event differently still works, but nothing here is confirmed against a live Codex invocation. |
| Cursor | `.cursor/hooks.json` (1.7+) | `stop` ✅ tested | **at risk** — `beforeSubmitPrompt` modifications reported to be silently discarded; CLI reported not to emit all configured events | If recall is undeliverable, publish Cursor as **capture-only**. Do not paper over it. |

## Measured cost

Every hook runs inside the owner's session, so these are latencies they feel. Measured end-to-end on the built binary (`node` baseline ~29 ms, subtract it for our own work), against a 300-note vault and a 19 MB transcript:

| Path | Before | After | What changed |
|------|--------|-------|--------------|
| `session-start` | 277 ms | **39 ms** | barrel no longer pulls BlockNote |
| `stop` (19 MB transcript) | 284 ms | **46 ms** | bounded 4 MB tail read + skip oversized lines |
| `user-prompt`, first of a session | 1198 ms | **403 ms** | includes the one index sync |
| `user-prompt`, subsequent | 781 ms | **154 ms** | sync throttled to once per minute |
| `user-prompt`, too short to search | 715 ms | **39 ms** | pure gate runs *before* the dynamic import |

Three fixes, each guarded by a test:

1. **BlockNote's converter is imported lazily** (`markdown.ts`). It cost ~400 ms and a static import made *every* headless invocation pay it — `brain` for a plain read, `brain-mcp` at startup, and recall, where it dominated everything. Barrel import: **424 ms → 38 ms**. Both exported functions were already async, so deferring is free.
2. **Capture tail-reads the transcript** (4 MB window). A real 50 MB / 9.8k-line session took ~190 ms and pushed the process to ~330 MB RSS on *every* stop; now ~16 ms and bounded memory. 4 MB is the measured knee — see `ambient-runtime.ts`.
3. **Prompt-time index sync is throttled** to once a minute. `syncIndex` costs ~110 ms on a 1000-note vault even when nothing changed, versus ~6 ms for the search itself. Dropping it outright would leave capture-written notes unindexed forever, so it is throttled rather than removed; a note may take up to a minute to become recallable.

Guarded by `ambient-perf.test.ts` (core) and `recall-perf.test.ts` (CLI). The regression assertions are comparative or generously bounded, so they catch a change in *kind* — an O(file-size) read returning, a per-prompt full-vault scan — without failing on a slow runner.

## Acceptance criteria

### Functional — capture (phase 1)

- [x] Core exposes one internal hook-event model; each client payload maps onto it via an adapter, with no client-specific field names above the adapter layer. — `hooks.ts` (`HookEvent`/`HookOutcome`, per-client event tables); `hooks.test.ts` (17 tests)
- [x] `SessionStart` handler emits vault identity + `RULES.md` digest as injected context. — `ambient-runtime.ts`; `run-hook.test.ts` (asserts `hookSpecificOutput.additionalContext` contains the vault's own rules, incl. from a nested subdirectory)
- [x] `Stop` handler emits a capture directive carrying the owner's `RULES.md` capture rules. — `ambient-runtime.ts`; `run-hook.test.ts` (asserts `{decision:'block'}` with rules + skeleton in `reason`)
- [ ] The live agent, so directed, actually files notes through core mutations — an end-to-end behaviour test against a real client, not provable from the hook side alone.
- [x] "Nothing happened" predicate suppresses the capture directive on sessions with no vault-relevant activity — proven by a session that triggers no directive. — `run-hook.test.ts` asserts **both streams empty** for a chat-only session, and for a session outside any vault
- [x] Deterministic session-skeleton extraction is a pure function over the transcript, tested independently of any model. — `transcript.ts`; `transcript.test.ts` (13 tests, incl. truncated/garbage input, de-dup, and per-category bounds)
- [x] The salience predicate itself is pure and tested: a session with no owner prompt, or one that changed nothing, is not worth capturing. — `isWorthCapturing`, `transcript.test.ts`
- [x] Capture/recall directive wording is assembled in core from `RULES.md` text (not read from any config of its own), with a stated fallback policy when a vault has no rules. — `ambient.ts`; `ambient.test.ts` (12 tests)
- [x] Capture writes go through existing core mutations only, and what protects them is now **measured rather than asserted**: writes are atomic ([ADR 0002](../../adr/0002-vault-concurrency-atomic-write-rename.md)) and deletes are recoverable via trash. — `server.test.ts` → "what protects an unattended capture write"
- [ ] **The E3 conflict guard does NOT apply to capture writes** — it is wired only to the desktop IPC, so a capture lands last-writer-wins and can silently overwrite an owner edit made seconds earlier. Pinned by a test that documents the gap ([ADR 0014 → Correction](../../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md)). **Open decision:** accept it, move captures to an inbox, or give the capture path its own hash-and-refuse guard.
- [x] Recall's index cost is isolated behind a **dynamic** import, so `session-start` / `stop` still never load SQLite. — `run-hook.ts`
- [x] `brain-hook` startup does not initialise the WASM SQLite index for `SessionStart` / `Stop` paths — asserted by a static import-closure walk over the real source, with a meta-test proving the guard is not vacuous. Measured: **~40 ms** wall clock for a full `stop` invocation of the built binary. — `ambient-runtime.test.ts` → `load cost guard`
- [x] `RULES.md` is read at hook time, so editing it changes behaviour with no rebuild and no restart. — `ambient-runtime.test.ts` changes the rules between two calls and asserts the directive changes

### Functional — recall (phase 2)

- [x] `UserPromptSubmit` handler runs hybrid search on the prompt text and injects matching notes as context. — `recall-hook.ts`; `run-hook.test.ts` (matching prompt injects the note; non-matching injects nothing)
- [x] Injection is budget-bounded (note count and character cap) and degrades to nothing rather than truncating mid-note — an over-budget note is **dropped whole**. — `recallContext`; `ambient.test.ts`
- [x] Recall reuses E4 `hybridSearch` — no second retrieval path. Recall does build its own *query* (`recallQueries`), because `buildMatchQuery` ANDs every token and a whole-sentence prompt therefore matches almost nothing; retrieval itself is unchanged. — `ambient.ts`; `ambient.test.ts`
- [x] Recall never costs the owner their prompt: a short prompt is not searched, and any failure yields no injection rather than an error. — `recall-hook.ts`; `run-hook.test.ts`

### Functional — prompt layers & clients

- [x] MCP server sends an `instructions` string, asserted from what the **client** receives over the real protocol handshake, not from what the server was configured with. — `server.ts`; `server.test.ts` → `client.getInstructions()`
- [x] Tool descriptions state trigger conditions imperatively — `search` says when to search, write tools point at the rules. — `tools.ts`; `server.test.ts` asserts triggers, not capability wording
- [x] All three client adapters ship with payload fixtures; a fixture mismatch fails a test rather than silently disabling steering. — `hooks.test.ts`, `run-hook.test.ts` (Claude Code snake_case, Cursor camelCase, Codex via subcommand)
- [x] Contract tests assert on the **injected output**, not only that parsing succeeded ([ADR 0014](../../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md) — payload drift fails silently). — every `run-hook.test.ts` case parses the emitted JSON and asserts its contents
- [x] Every row of the capability matrix above is backed by a passing test, and any half that cannot be delivered on a client is published as unsupported for that client rather than left implied. — Cursor ships capture-only and its install says so; Codex has no install target at all rather than a guessed one
- [ ] Claude Code salience gate compared against a `"type":"prompt"` hook; the cheaper mechanism wins and the comparison is recorded.
- [x] Install command is idempotent, reports the config diff it applied, **and states that hooks load at session start so a client restart is required** before the change takes effect. — `hook-install.ts` (pure `planHookInstall` + explicit apply, `--dry-run`); `hook-install.test.ts` (9 tests), `run-hook.test.ts`
- [x] Install preserves other tools' hooks and refuses to rewrite a config it cannot parse. — `hook-install.test.ts`
- [x] Lint / typecheck / unit tests / build pass for touched packages. — 403 tests green; lint clean; 0 type errors
- [x] Every hook path is measured, not assumed, and each optimisation is guarded by a test — see **Measured cost** above. — `ambient-perf.test.ts`, `recall-perf.test.ts`

### E2E validation

- [x] Fed a recorded Claude Code `Stop` payload against a temp-dir vault, `brain-hook` emits a capture directive containing that vault's `RULES.md` rules. — `run-hook.test.ts`; also smoke-tested against the built binary
- [x] Same payload with an empty-activity session emits no directive — both streams empty. — `run-hook.test.ts`
- [x] Fed a `UserPromptSubmit` payload whose text matches a seeded note, the handler injects that note; a non-matching prompt injects nothing. — `run-hook.test.ts`
- [x] Codex and Cursor payloads for the equivalent `stop` event produce equivalent output from the same core model, via their own field spellings. — `run-hook.test.ts`
- [ ] Desktop E2E: a capture pass writing into an open note does not clobber the editor's unsaved state.

## Notes

- **The write policy is the accepted risk.** Captures auto-file directly into the vault, including appends to notes the owner authored, with no review queue — recoverability comes from trash + atomic rename + conflict guard. Inbox-staged writes are the documented fallback if this proves damaging ([ADR 0014](../../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md) → Revisit if).
- No new egress: the distilling agent is the one already in the conversation. Core gains no model credentials in this epic — that was the deciding objection against a background distiller.
- Hook payload shapes are third-party and unversioned. Treat every adapter as a contract that will break, and prefer failing loudly to steering silently.
- Marketing (`apps/web`) may describe ambient capture only after phase 1 ships.
