# 0015. Use Node’s built-in SQLite for local search

Accepted on 16 December 2026. Supersedes the default engine in [ADR 0006](0006-wasm-sqlite-for-derived-index.md) and amends the journal choice in [ADR 0002](0002-vault-concurrency-atomic-write-rename.md).

## Why change now?

The original app used Node 20. The desktop search process and supported CLI and MCP runtimes now include [node:sqlite](https://nodejs.org/api/sqlite.html) with FTS5. This gives us a faster database without a separate native build. Node 22 and 24 may print an experimental API warning on stderr.

On an M1 Max with 32 GB of memory, three runs per engine gave these medians. Each run inserted 1,000 synthetic notes in one transaction and timed 75 prefix searches. The test excludes file parsing, model inference and opening the app.

| Engine | Index 1,000 notes | Median query |
| --- | ---: | ---: |
| SQLite in WebAssembly | 64 ms | 0.99 ms |
| Node’s SQLite | 16 ms | 0.35 ms |

Run `pnpm --filter @brain/core build`, then `node packages/core/scripts/compare-sqlite.mjs` to repeat the comparison on another device.

## Compatibility and concurrency

The app, CLI and MCP use the same schema, model keys and SQLite engine. Core caches prepared statements per connection. The desktop keeps synchronous SQL in a separate utility process. The previous WebAssembly driver remains available by explicitly passing `'wasm'` to `openSearchIndex`. Close one engine before opening the other. The older driver could not open a database saved in WAL mode, so both use SQLite’s rollback journal. Tests cover switching engines both ways with existing vectors.

Normal synchronisation takes a snapshot of indexed hashes, reads files outside the write transaction, then commits up to 128 changed notes at a time. A writer checks the previous hash again under the lock. If another process has advanced the entry, the stale batch leaves it alone. SQLite waits up to 1.5 seconds for a competing writer. An explicit full rebuild still uses one transaction.

## Disk activity

Reopening a vault still reads files to detect offline changes. Unchanged notes need no index writes. Editing a title or a tag updates the note row. Matching passages retain their text index and vectors, even if their position changes. Changing the model or explicitly rebuilding the index can still require a full embedding pass. Note saves retain their existing atomic write and durability guarantees.

Run `node packages/core/scripts/compare-writes.mjs` to check the effect on a 100-passage synthetic note. Ten reopens and searches left the database unchanged. A tag edit changed two 4 KiB blocks and required no embeddings. One paragraph edit changed 16 blocks and required one embedding. Previously these edits changed 162 and 163 blocks respectively and each recomputed 100 embeddings. This measures differences between database snapshots. Journal traffic, operating system caches and physical SSD writes are outside the measurement.
