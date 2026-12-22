# E14 — Self-improving, local-first agent memory

This epic owns the next major capability after E13. See [PRD §3.10](../prd.md#310-local-agent-memory) and the [epic index](index.md).

## The loop

A coding agent corrects a mistake, verifies the result and proposes a short lesson with its evidence and origin. The owner can edit, approve or reject the proposal. A later session working in that project can recall the approved lesson. Retire outdated guidance from the same screen.

The baseline is the existing vault-wide search and direct note capture. An ordinary inbox folder would put unreviewed material into search, embeddings and prompt context. A transcript collector would keep much more than the correction needed. Use a separate local review file and the agent already doing the work. Preserve the existing note workflow for unrelated notes.

## First increment (0.4.0)

- [x] The owner enables individual project folders. Pausing blocks proposals and recall without deleting history.
- [x] MCP and CLI can propose and find relevant approved lessons. Neither can approve its own work.
- [x] Local records preserve the proposal, source, evidence, project, dates and decision. Duplicate submissions do not reset review. Malformed files and stale reviews cannot overwrite decisions.
- [x] The desktop inbox supports editing before approval, rejecting, reconsidering and retiring. New proposals appear without reopening the app.
- [x] Prompt recall uses the supplied working directory, the existing relevance threshold and the shared prompt budget. No unrelated projects, rejected drafts or private evidence enter automatic recall.
- [x] The live agent can propose a verified correction through existing capture hooks. No new model service or background recording.
- [x] An Electron journey exercises submission, review and reuse with synthetic projects. Regression tests exercise project separation and revocation.

## Lesson revisions (0.4.1)

- [x] Detect exact replay across edits and flag possible overlaps within the project without disclosing private drafts.
- [x] Propose an enhancement or replacement against a specific approval, retain the earlier decision on rejection and suppress superseded guidance after approval.

## Evaluation and follow-ups

The core test exercised 20 synthetic project sessions with the same query. All ten approved projects returned their own result. The other ten returned nothing. Replaying all proposals created zero duplicates. The [Electron test](../../../apps/desktop/e2e/memory.spec.ts) exercises the CLI, a live desktop review and a fresh prompt hook. See the [agent guide](../../guides/agent-integration.md#project-memory) for a manual run.

Measure useful recall separately from owner acceptance. Run a voluntary owner review of real work before claiming the feature saves time. Keep handoff briefs, stale source detection and explicit skill export as follow-ups. Never install executable instructions automatically.
