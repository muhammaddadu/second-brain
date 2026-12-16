# System Architecture

> **This doc owns:** the system shape — processes, surfaces, data flow, and concurrency. **For code layout see** [app-architecture](app-architecture.md); **for storage formats see** [data-model](data-model.md); **for library choices see** [tech-stack](tech-stack.md).

**Status: built** — traces to [PRD §3.3–§3.5](../product/prd.md). All planned epics (E0–E9) have shipped: the desktop app and core (vault ops, watcher, conflict guard, Markdown import/export), the derived index/search leg (keyword FTS + optional semantic embeddings, hybrid-ranked — [ADR 0006](../adr/0006-wasm-sqlite-for-derived-index.md)/[0007](../adr/0007-embeddings-provider-config-and-vector-storage.md)/[0008](../adr/0008-embedding-provider-adapters-and-discovery.md)), the **knowledge-graph view**, the **`brain` CLI**, the **`brain-mcp` MCP server** (thin surfaces over core), databases, and wikilinks. The app is packaged for distribution ([ADR 0011](../adr/0011-packaging-and-distribution-electron-builder.md)).

## Background search

Opening a vault starts a watcher and returns control to the editor. Once the watcher is ready, the search process checks files against their stored hashes. It prunes offline deletions in one transaction. Opening the same vault still checks the files because other tools can edit them while the app is closed.

Main sends conflict notifications separately and groups changed paths in 100 ms windows. The search process reads each path’s final state and serialises writes. It caches link targets and re-resolves them when notes change. The index only needs new vectors for changed passages or a different model. A late embedding can only be saved against the same text and active provider.

Keyword results appear first. The palette waits briefly before asking for semantic results and keeps the selected note fixed once you start navigating. Pausing embeddings leaves keyword search running. Closing the last window on macOS leaves the app running. Quitting stops the watcher and workers. On Windows and Linux closing the last window quits the app.

## Shape

Everything is a shell over one core library; the vault directory on disk is the single source of truth, and the search index is derived from it.

```mermaid
graph TD
    subgraph Surfaces
        APP["Desktop app (Electron)<br/>React + BlockNote renderer<br/>main + search process + Markdown worker"]
        CLI["brain CLI<br/>headless, scriptable"]
        MCP["MCP server (stdio)<br/>tools for agents"]
    end
    CORE["packages/core<br/>vault ops · note envelope · tree ·<br/>Markdown import/export · watcher ·<br/>index & hybrid search"]
    subgraph "Vault directory (source of truth)"
        NOTES["BlockNote JSON notes<br/>in owner-chosen folders"]
        RULES["Rules (Markdown, in-vault)"]
        INDEX["SQLite index (FTS5 + vectors)<br/>derived, rebuildable"]
    end
    OWNER((Owner)) --> APP
    AGENT((AI agent)) --> MCP
    AGENT --> CLI
    APP --> CORE
    CLI --> CORE
    MCP --> CORE
    CORE --> NOTES
    CORE --> RULES
    CORE --> INDEX
```

## Key properties

- **One core, three shells.** All vault logic lives in `packages/core`; the app (via IPC from the renderer to the Electron main process), the CLI, and the MCP server are thin adapters. Identical behaviour across surfaces is a PRD requirement (§3.5), not an aspiration.
- **Files first, index derived.** Any process may be the writer; the index updates incrementally from file changes and can always be rebuilt from scratch ([PRD §3.4](../product/prd.md)). Nothing is stored only in the index.
- **Headless-capable.** CLI and MCP server run without the desktop app; agents work on the vault while the app is closed.
- **Local-first.** No network calls in the default configuration ([PRD §4.1](../product/prd.md)); remote embedding providers are opt-in at the core seam.

## Concurrency

Multiple processes (app + agent via CLI/MCP) can touch the vault at once. The mechanism is **atomic write-then-rename with watcher-driven refresh, and SQLite in WAL mode** — decided in E0, rationale in [ADR 0002](../adr/0002-vault-concurrency-atomic-write-rename.md). Each note write goes to a same-directory temp file, is fsync'd, then renamed over the target (atomic → no torn reads); every surface watches the vault and refreshes its view on change; the index runs WAL for safe multi-process access. This primitive guarantees the integrity of each write and records a content hash so a concurrent edit is *detectable*; the never-clobber policy (surface both versions, lose neither) is E3's conflict guard — **implemented**: core `watchVault` + a guarded compare-and-swap save (`updateNoteBlocksGuarded`), with the desktop editor showing Reload / Keep-mine. Advisory locking and a single-writer daemon were considered and rejected — see the ADR.

## What doesn't exist here

No server, no cloud, no deployment target — this is a desktop app plus local processes, which is why there is no `docs/operations/` tree. Packaging/distribution of the app is deferred until after E6 (see [epics](../product/epics/index.md)).
