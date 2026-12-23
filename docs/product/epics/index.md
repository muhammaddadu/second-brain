# Epics — Build Plan & Self-Evaluation Index

> **This doc owns:** the build plan — the ordered epics, their dependencies, and how their acceptance criteria are self-evaluated. **For scope see** [PRD](../prd.md); **for modules see** [app architecture](../../architecture/app-architecture.md).

Each **epic** is a shippable slice of scope with its own file, deliverables, and **checkbox acceptance criteria the agent uses to self-evaluate** progress. Epics are ordered because each one's groundwork is what the next builds on.

## How to use these files

- **Pick the next epic** from the table below — don't build ahead of it.
- Each epic file carries **`- [ ]` acceptance criteria** in two groups:
  - **Functional** — what the feature must do, mapped to PRD sections.
  - **E2E validation** — the end-to-end behaviour a test must prove.
- **Self-evaluation:** an epic is *done* only when **every box is checked** and the project's lint/typecheck/test/build all pass. To self-evaluate, read each unchecked box, find the code/test that satisfies it, and either check it (with the evidence) or leave it and explain the gap. Tick a box only when a test or concrete artifact proves it — never on intent.
- **Keep boxes honest.** A checked box without a passing test or shipped artifact is a bug. Criteria are append-friendly: if a requirement surfaces mid-epic, add a box rather than widening an existing one.

## Epics at a glance

Epic IDs are stable (never renumbered); **table order is the build order**.

| Epic | Title | Status | Depends on |
|------|-------|--------|-----------|
| [E0](E0-vault-core.md) | Workspace skeleton & vault core | ✅ Done | — |
| [E1](E1-desktop-shell.md) | Desktop shell & folder navigation | ✅ Done | E0 |
| [E2](E2-blocknote-editor.md) | BlockNote editing & Markdown import/export | ✅ Done | E1 |
| [E7](E7-diagrams.md) | Diagrams as first-class blocks | ✅ Done | E2 |
| [E3](E3-file-actions.md) | File actions & live vault updates | ✅ Done | E2 |
| [E4](E4-search-rag.md) | Search index, RAG & knowledge graph | Done ✓ | E0 (UI parts: E1) |
| [E5](E5-cli.md) | CLI surface | Done ✓ | E0, E4 |
| [E6](E6-mcp-rules.md) | MCP server & vault rules | Done ✓ | E5 |
| [E8](E8-databases.md) | Databases | Done ✓ | E2, E3 |
| [E9](E9-wikilinks.md) | Wikilinks | Done ✓ | E2, E4 |
| [E11](E11-multi-hop-recall.md) | Multi-hop recall | Done ✓ | E4, E6, E9 |
| [E12](E12-markdown-vaults.md) | Markdown-powered vaults | Done ✓ | E0, E2, E3, E8 |
| [E13](E13-ambient-capture-and-recall.md) | Ambient capture & recall | Done ✓ (capture + recall) | E4, E6, E9, E11 |
| [E14](E14-local-agent-memory.md) | Self-improving, local-first agent memory | **First increment in 0.4.0** | E4, E6, E13 |
| [E15](E15-living-collections.md) | Living Collections | **Current** | E9, E12, E14 |
| [E10](E10-deeper-memory-semantics.md) | Deeper memory semantics | **Proposed** (decide later; multi-hop → E11, capture → E13) | E4, E6, E9 if pursued |

> **E12 shipped 2026-07-28.** It makes a vault's note format a choice — Markdown-powered or JSON-powered — with per-file dispatch so an existing folder of `.md` notes opens and edits in place ([ADR 0013](../../adr/0013-per-file-note-format-markdown-vaults.md)).

> **E13 shipped 2026-08-05** (capture + recall; see its file for the criteria still open). It closes the gap between the vault being *accessible* to agents and being *kept current* by them: client hooks inject the owner's `RULES.md` as capture policy so the live agent files notes without being told ([ADR 0014](../../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md)).

> **E10 is not in the active build order.** It parks remaining reference-inspired ideas (memory status, richer auto-linking). Multi-hop recall shipped as [E11](E11-multi-hop-recall.md); capture graduated to [E13](E13-ambient-capture-and-recall.md). Cloud-hosted memory stays out — see E10.

## Build order & dependencies

```mermaid
graph LR
    E0[E0 Vault core] --> E1[E1 Desktop shell]
    E1 --> E2[E2 BlockNote editor]
    E2 --> E7[E7 Diagrams]
    E2 --> E3[E3 File actions]
    E0 --> E4[E4 Search, RAG & graph]
    E1 -.search UI.-> E4
    E4 --> E5[E5 CLI]
    E0 --> E5
    E5 --> E6[E6 MCP & rules]
    E2 --> E8[E8 Databases]
    E3 --> E8
    E2 --> E9[E9 Wikilinks]
    E4 --> E9
    E4 --> E11[E11 Multi-hop recall]
    E6 --> E11
    E9 --> E11
    E0 --> E12[E12 Markdown vaults]
    E2 --> E12
    E3 --> E12
    E8 --> E12
    E4 --> E13[E13 Ambient capture & recall]
    E6 --> E13
    E9 --> E13
    E11 --> E13
    E13 --> E14[ E14 Local agent memory ]
    E14 --> E15[ E15 Living Collections ]
```

## Testing is first-class

E2E testing is not a final phase and not its own epic — it's a standing requirement woven into every epic. The shared harness (test runner + temp-dir vault fixtures with synthetic notes) lands in E0; every feature epic carries its own E2E criteria and ships the specs that prove them. Core and CLI epics test against a fixture vault; desktop epics add UI-level E2E once E1 establishes the app harness.

## Out of scope

Everything in [PRD §5](../prd.md#5-out-of-scope-v1): sync, mobile, collaboration, agent permission tiers, plugins, publishing. Don't build ahead of the epics.

Version 0.4.0 introduces [E14 — Local agent memory](E14-local-agent-memory.md). Proposed post-v1 ideas (not scheduled): [E10 — Deeper memory semantics](E10-deeper-memory-semantics.md).
