# Architecture Decision Records

> **This doc owns:** architecture decision records — the WHY behind hard-to-reverse technical choices. **For what the current design is see** [data-model](../architecture/data-model.md) and [system-architecture](../architecture/system-architecture.md), which link here instead of restating rationale.

Significant architecture decisions, one per file, append-only. A decision is never rewritten — it is superseded by a new ADR. Routing index: [docs/README.md](../README.md).

| ADR | Title | Status |
|-----|-------|--------|
| [0001](0001-blocknote-json-canonical-note-format.md) | Store notes as BlockNote JSON; Markdown becomes an export/input format | accepted (amended by [0013](0013-per-file-note-format-markdown-vaults.md)) |
| [0002](0002-vault-concurrency-atomic-write-rename.md) | Coordinate concurrent vault writes with atomic write-then-rename + watcher, not locking or a daemon | accepted |
| [0003](0003-headless-markdown-conversion-server-util.md) | Convert Markdown in headless core via @blocknote/server-util | accepted |
| [0004](0004-databases-as-folders-of-notes-with-schema.md) | Model databases as a folder of notes plus a schema descriptor, values in note metadata | accepted |
| [0005](0005-manual-ordering-per-folder-sidecar.md) | Persist manual folder/note order in a per-folder `.order.json` sidecar | accepted |
| [0006](0006-wasm-sqlite-for-derived-index.md) | Build the derived search index on WASM SQLite (`node-sqlite3-wasm`), not a native binding | superseded by [0015](0015-built-in-sqlite.md) |
| [0007](0007-embeddings-provider-config-and-vector-storage.md) | Configure embeddings via an OpenAI-compatible provider; store vectors in the same SQLite index | accepted |
| [0008](0008-embedding-provider-adapters-and-discovery.md) | Embedding providers as adapters behind one interface, with local discovery and keychain secrets | accepted |
| [0009](0009-agent-guide-and-installable-skill.md) | Ship a maintained in-vault agent guide (AGENTS.md) and an installable global agent skill | accepted |
| [0010](0010-wikilinks-plain-text-with-nondestructive-rendering.md) | Wikilinks: plain `[[target]]` text, path-then-title resolution, non-destructive rendering | accepted |
| [0011](0011-packaging-and-distribution-electron-builder.md) | Package & distribute with electron-builder (per-OS installers; signing credential-gated) | accepted |
| [0012](0012-macos-code-signing-fastlane-match-api-key.md) | Sign macOS builds with fastlane match; notarize with an App Store Connect API key | accepted |
| [0013](0013-per-file-note-format-markdown-vaults.md) | Dispatch note format per file; let a vault default to Markdown or JSON | accepted |
| [0014](0014-ambient-capture-and-recall-via-agent-client-hooks.md) | Keep the vault current from agent-client hooks that inject `RULES.md` and let the live agent write | accepted |
| [0015](0015-built-in-sqlite.md) | Use Node’s built-in SQLite for local search and keep existing indexes readable | accepted |
