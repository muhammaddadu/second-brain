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

## Deployment

The packaged app and its local processes run without a Second Brain server. Optional connectors and configured model providers can communicate with remote services. See [building and releasing](../guides/building-and-releasing.md).

## Living Collections (E15)

Electron main owns credentials, connection dialogs and the scheduler for the active vault. The renderer receives status, temporary pairing codes, chat choices and review details. Account tokens stay in main. Core validates the selected scope, reads sources and prepares guarded note changes. Codex CLI and Claude Code run outside the vault with restricted arguments. Setup chat receives the owner's request, prior draft and last question. Its structured output can suggest an audience but cannot supply a routing address.

### Source and audience checks

Setup checks known installation locations and saved bindings. Before reading the WhatsApp token, core verifies the process behind an established IPv4 loopback connection against the executable in the selected folder. It checks the working directory where available and the managed child PID when supplied. It uses that socket once, without redirects or automatic retries. The owner still needs to trust the installed bridge and its store. Detection cannot establish the provenance of an existing binary. A saved Microsoft sign-in or installed CLI indicates availability only.

On request, main reads the linked account and direct chat headers from the local bridge. The picker searches the complete list by name or number. Roles and identifiers come from the source. Groups, self and unresolved private IDs stay outside automatic audience selection. Core records the approved selections or baseline and exclusions. It rechecks the directory for broad policies at approval. Later checks use incoming headers to identify eligible chats before reading bodies. One read-only SQLite snapshot per chat validates message origins and timestamps across the thread, including older rows, before returning text.

### Scheduling and delivery

A 15-second wake-up checks for due work. Main checks that note schedules are readable, then services automatic replies and note jobs. An exclusive profile lock serialises note runs. The owner can choose manual runs, the desktop timer or requests from a local agent task for each note collection. The CLI can queue a request by job ID. The CLI and MCP setup links preselect source and kind only. Neither surface can enable or trigger automatic replies.

Note previews live in main for ten minutes. Approval checks the saved schedule revision, active vault, rules digest and target bytes before applying the previewed changes. Changed vault rules pause scheduled note updates. The owner reviews the meaning of the rules.

Automatic replies run only on the desktop timer. Main binds the selected account, audience, provider, draft and vault rules to a short-lived review. After approval, core checks freshness, exclusions and per-person limits. It gives the configured provider bounded conversation context and, where eligible, matching lines from one People note. A second call assesses the proposed reply. The provider has no send operation. Main rechecks the conversation, note revision, account, rules and active schedule before disclosure and at delivery. Core reserves the event durably before writing to the verified socket. The bridge cannot combine this final check and the remote send into one transaction.

See [setup and recovery](../guides/agent-integration.md#living-collections) and the [storage contract](data-model.md#living-collections-e15).
