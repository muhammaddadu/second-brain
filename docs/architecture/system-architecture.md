# System Architecture

> **This doc owns:** the system shape — processes, surfaces, data flow, and concurrency. **For code layout see** [app-architecture](app-architecture.md); **for storage formats see** [data-model](data-model.md); **for library choices see** [tech-stack](tech-stack.md).

**Status: built** — traces to [PRD §3.3–§3.5](../product/prd.md). All planned epics (E0–E9) have shipped: the desktop app and core (vault ops, watcher, conflict guard, Markdown import/export), the derived index/search leg (keyword FTS + optional semantic embeddings, hybrid-ranked — [ADR 0006](../adr/0006-wasm-sqlite-for-derived-index.md)/[0007](../adr/0007-embeddings-provider-config-and-vector-storage.md)/[0008](../adr/0008-embedding-provider-adapters-and-discovery.md)), the **knowledge-graph view**, the **`brain` CLI**, the **`brain-mcp` MCP server** (thin surfaces over core), databases, and wikilinks. The app is packaged for distribution ([ADR 0011](../adr/0011-packaging-and-distribution-electron-builder.md)).

## Background search

Opening a vault starts a watcher and returns control to the editor. Once the watcher is ready, the search process checks files against their stored hashes. It groups offline deletions into batches of up to 128 changes. Opening the same vault still checks the files because other tools can edit them while the app is closed.

Main sends conflict notifications separately and groups changed paths in 100 ms windows. The search process reads each path’s final state and serialises writes. It caches link targets and re-resolves them when notes change. The index only needs new vectors for changed passages or a different model. A late embedding can only be saved against the same text and active provider.

Keyword results appear first. The palette waits briefly before asking for semantic results and keeps the selected note fixed once you start navigating. Pausing embeddings leaves keyword search running. Closing the last window or quitting releases the desktop search process. If the owner enabled [indexing after quit](../guides/getting-started.md#keep-search-up-to-date-after-quitting), a separate watcher uses the bundled Node runtime. Only a disposable child process loads model weights. The next window removes the watcher’s session file before opening a new index handle.

On macOS, closing the last window starts a native menu bar accessory. The editor leaves the Dock once the menu is ready and returns on reopen or if the menu fails. The detached watcher runs under the bundled UI-element helper. When the editor exits, the watcher detects the closed input pipe and takes over the menu. The accessory only returns menu commands to its parent and exits with it.

The editor, CLI, MCP and prompt hooks call the same core ranking function, `hybridSearch`, against the same per-vault SQLite index. The desktop keeps an open handle and an adapter. CLI and MCP use `searchVault` to reconcile files before a query and remove the editor’s snippet highlighting. The prompt hook shares the local provider and ranking but checks freshness separately and applies the owner’s match threshold before sharing excerpts.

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

## Project lessons (E14)

The desktop registers folders through a native picker and passes owner decisions to core over IPC. Agent clients can propose lessons and retrieve approved text. A lightweight reader checks the calling project at stop time without opening SQLite. Prompt-time recall combines approved lessons with fresh search hits in the existing context budget. Decisions are read directly from the [local review file](data-model.md#agent-memory-e14) on each request so the search index refresh interval cannot delay revocation.

## Concurrency

The desktop app and coding agents can edit the same vault. Core writes each note to a temporary file in the same directory, flushes it, then renames it over the target. The watcher reports changes. The editor checks the content hash before saving and offers to reload or keep your version if the file has changed ([ADR 0002](../adr/0002-vault-concurrency-atomic-write-rename.md)). The search process, CLI and MCP coordinate index updates through short SQLite transactions and a rollback journal ([ADR 0015](../adr/0015-built-in-sqlite.md)).

From 0.3.4, the desktop, CLI and MCP hold a shared per-vault writer lock across the last version check and file publication. The returned hash describes the bytes that writer published. A title change creates the new file exclusively before removing the original, so an interruption can leave both copies. Other editors do not participate in the lock. See [agent integration](../guides/agent-integration.md#editing-existing-notes-from-034).

## What doesn't exist here

No server, no cloud, no deployment target — this is a desktop app plus local processes, which is why there is no `docs/operations/` tree. Packaging/distribution of the app is deferred until after E6 (see [epics](../product/epics/index.md)).

## Living Collections (E15)

The desktop main process owns credentials, dialogs and an active-vault scheduler. The renderer receives bounded contact choices, additions for owner review, status and temporary pairing codes. Account tokens never cross this IPC boundary. Core validates specs, reads selected sources, runs optional restricted CLI summarisation outside the vault and constructs guarded note patches. The desktop holds each preview in memory for ten minutes. Approval checks the job revision, active vault, rules digest and target bytes before applying those same patches under the vault write lock.

An exclusive profile lock serialises runs. A 15-second wake-up services due timers and valid requests for externally scheduled jobs. A job has exactly one scheduling mode. The CLI can queue a request for a known job ID but cannot configure a connector. MCP and CLI setup links only preselect source and kind. The desktop rechecks the account and rules before importing. A changed rules file pauses updates. See [operator instructions](../guides/agent-integration.md#living-collections) and the [storage contract](data-model.md#living-collections-e15).

Setup checks bounded locations and the owner’s saved bindings. Before reading a token the transport verifies the process behind the established loopback connection against the expected executable. It uses that same socket once. An existing bridge remains a trusted local installation with broad account access. Detection does not validate a third-party binary’s provenance. A saved Microsoft login and the presence of a command-line tool indicate availability only.

The conversation runs in a temporary directory with restricted CLI arguments. Structured output can propose a plan but cannot supply a routing address. Main binds one discovered direct recipient, the account and a fresh approval token. A People excerpt requires an exact collection and note match plus manual selection. The provider receives the selected excerpt during setup only. At runtime the desktop timer checks the authorised account, contact, active vault and rules. Only recognised short phrases can reach two separate model calls. Both review the policy. Core restricts output to an approved phrase. The CLI and MCP cannot enable or trigger a reply. See the [delivery ledger](data-model.md#living-collections-e15) for recovery.
