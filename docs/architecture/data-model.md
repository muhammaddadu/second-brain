# Data Model

> **This doc owns:** what's stored and its formats — note files (both formats), the envelope and metadata, tags, rules location, and the index schema. **For process shape see** [system-architecture](system-architecture.md); **for requirements see** [PRD §3.1–§3.4](../product/prd.md).

**Status: partly built** — the note envelope, tree, trash, vault marker, and Markdown import/export have shipped (E0/E2/E3/E7); the derived index schema is still the spec E4 builds to. The **Markdown note format** and per-file format dispatch shipped in [E12](../product/epics/E12-markdown-vaults.md) ([ADR 0013](../adr/0013-per-file-note-format-markdown-vaults.md)). Refine here (not in code comments) as the rest lands.

## The vault

A vault is a plain directory the owner chooses. Its folder hierarchy **is** the organisational hierarchy ([PRD §3.2](../product/prd.md)) — no mapping layer. App/index internals live under a reserved `.brain/` directory at the vault root, excluded from the note tree.

```
<vault>/
  Journal/2026-07-07.note.json   # a JSON-format note (BlockNote envelope), anywhere, any depth
  Journal/2026-07-08.md          # a Markdown-format note (frontmatter + body) — same vault, both legal
  Journal/.order.json            # optional per-folder manual order (see Manual order)
  Projects/…/index.note.json
  AGENTS.md                      # app-maintained agent guide — the filesystem contract (ADR 0009)
  RULES.md                       # owner's vault rules — plain Markdown (deliberate exception, see Rules)
  agent-memory.json              # optional private project lessons and owner decisions (E14)
  .brain/
    vault.json                   # marker identifying this folder as a vault (created on first open)
    index.db                     # derived SQLite index — safe to delete, rebuildable
    trash/                       # soft-deleted notes (PRD §4.2)
```

### Agent memory (E14)

The optional vault-root `agent-memory.json` is the record of project registration, proposals and decisions. Keep it in a private backup. The note tree, note export, full-text search, graph and embedding pipeline omit it. Ordinary note mutations reject this reserved name. The desktop watcher refreshes the inbox when the file changes.

- The version 1 document has a `projects` array. Each project holds a canonical absolute directory `root`, an `enabled` boolean and a `lessons` array. Multiple projects can use one vault.
- A lesson stores a UUID `id`, an ISO `created` time, `title` (120 characters), original `lesson` (900), `evidence` (600), `source` (240) and an ordered `decisions` array. All four proposal fields require nonblank text. Duplicate lesson checks compare the original and every decision within the project after Unicode NFC, case and whitespace normalization. Equal titles or at least five shared search terms covering 75% of the smaller term set flag a possible match for the proposer.
- A proposed update includes an optional `replaces` object with the earlier approved lesson’s `id`, its whole-record `revision` and a `kind` of `enhance` or `supersede`. Links point to older rows in the same project. One update can await review per target. The first approval checks the target revision and appends retirement and approval atomically. A previously approved link permanently excludes its predecessor from recall, including when a legacy client recorded only the approval. Retiring the successor never revives older instructions.
- An empty decision log means pending. Every decision appends `{ status, lesson, at }` with the text and timestamp at that point. Pending can become approved or rejected. Approved can become retired. Rejected and retired can return to pending for a new review. Only the final approved text and title participate in matching.
- The app verifies a revision of the whole lesson under the same writer lock used for notes. It checks for external changes before atomically replacing the file with owner-only permissions on POSIX. Corrupt data, unknown versions, symlinks and files over 4 MiB block writes. Preserve the original before repair.
- When adding a project and the vault is in a Git working tree, core adds `/agent-memory.json` to the vault's `.gitignore` if missing. An ignore rule cannot untrack an existing file or control third-party backup software. Keep this file private.

### What counts as vault content

The note tree, the search index, and the watcher all skip the same set of directories, at any depth:
**any dot-directory** (`.brain`, `.git`, `.obsidian`, `.vscode`, …) and a small list of dependency/
build folders (`node_modules`, `vendor`, `target`, `__pycache__`, `venv`). One predicate in core
(`isIgnoredDirName`) so they can never disagree.

`.git` is named explicitly in that list rather than left to the dot-directory rule: a vault is often
inside a repo, and a stray write into `.git` can corrupt it, so "never touch `.git`" is a standing
guarantee and not a side effect of a heuristic. The rule is enforced at the **path trust boundary**
(core's `resolveInVault`), not just in the walk — otherwise a caller could still name
`.git/hooks/notes.md` directly and have core read or write it.

This is not cosmetic. A JSON vault only ever contained notes the app created, so junk directories were
invisible for free; once `.md` became a note extension ([ADR 0013](../adr/0013-per-file-note-format-markdown-vaults.md))
a folder of Markdown is often a *project* folder, where `node_modules` alone holds thousands of
`README.md` files. Listing those as notes — and pointing a recursive watcher at `.git` — is what made
opening such a folder lock the app up (see `LEARNINGS.md`).

The presence of `.brain/vault.json` is what makes a folder a *vault* (`core.isVault`); `core.initVault` creates it. This lets first-run setup create a fresh, dedicated vault in one click and recognise previously-used folders, instead of dropping the owner into a raw folder picker over an arbitrary directory.

### Vault marker (`.brain/vault.json`)

```json
{ "version": 1, "created": "2026-07-07T09:30:00Z", "defaultNoteFormat": "json" }
```

- `defaultNoteFormat` (E12 ✓) — `"json" | "markdown"`: the format used for **new** notes in this vault. It is a default, not a constraint; a note's actual format is always its own extension (see Note formats). Absent → `"json"`.
- The marker is read-write from E12 on (`readVaultMarker` / `setDefaultNoteFormat`); it was write-once before.
- **Opening an unmarked folder** infers the default: contains `.md` files and no `.note.json` → `"markdown"`, otherwise `"json"`. This is what makes "open my existing Markdown folder" work with no import step.

### Local write coordination

Core uses `.brain/writes.db` only for a short SQLite write lock. It contains no notes, schema or revision history. The current revision is calculated from the exact note bytes. An update must keep its format. Conversion is a separate operation.

### Manual order

A folder's children are shown folders-first, then alphabetical — **unless** the folder holds an `.order.json` sidecar, in which case listed children come first in that order and the rest fall back to the default sort. The file is a JSON array of on-disk entry names (a folder's directory name, a note's full filename *including* whichever note extension it has), e.g. `["Ideas", "b.note.json", "a.md"]`. Converting a note's format changes its filename, so a stale order entry is simply ignored — the sidecar is advisory (below). It is written by `core.setFolderOrder` (atomic write) when the user drags to reorder, and read by `core.listTree`.

It is **advisory and self-healing**: missing, partial, or malformed → default sort; unknown/stale entries are ignored and pruned on the next reorder; it never causes a note to disappear. Order lives inside the folder so it travels with the content on move/copy, and is intentionally *not* preserved by Markdown export (order is a presentation preference, not note content). Rationale and alternatives: [ADR 0005](../adr/0005-manual-ordering-per-folder-sidecar.md).

## Note formats

One note = **one file**, in one of two formats. Which one a given file uses is decided by **its own extension**, never by a vault-wide mode — so a vault may hold both, and converting is a per-note operation ([ADR 0013](../adr/0013-per-file-note-format-markdown-vaults.md)). The vault marker records only the default for *new* notes.

| Extension | Format | Canonical content | Fidelity |
|-----------|--------|-------------------|----------|
| `.note.json` | JSON envelope | `blocks` = the native BlockNote document | Exact; unchanged notes are byte-identical on rewrite |
| `.md` (E12 ✓) | YAML frontmatter + Markdown body | the Markdown text | Content and Markdown-expressible structure survive; formatting normalizes on save |

Core resolves the format through a registry (extension → parse/serialize) rather than a single constant, so a third format would be one entry. Everything above the parsed envelope — search, embeddings, graph, multi-hop recall, databases, trash, watcher, conflict guard, `.order.json` — is format-blind and behaves identically.

### Capability matrix

What an owner actually gives up by choosing Markdown. This table is the contract the app states up front (a one-time notice per Markdown vault); it is proven by test, not just prose (`fidelity.test.ts`).

| Capability | JSON vault | Markdown vault |
|---|---|---|
| BlockNote fidelity | exact — the editor's document persisted verbatim | **normalized on every save**: nested children of non-list blocks flatten, styles Markdown can't express are dropped |
| Unchanged note is byte-identical on rewrite | ✅ guaranteed | ❌ re-serialization normalizes the file |
| Edit in any text editor · clean `git` diffs · `grep`/`sed` | ❌ (JSON; export instead) | ✅ — the reason to choose it |
| Diagrams (Mermaid) | ✅ | ✅ — fenced ```` ```mermaid ```` survives cleanly |
| Wikilinks, tags, titles, manual order | ✅ | ✅ — plain text / frontmatter / sidecar, all format-neutral |
| Search, embeddings, knowledge graph, multi-hop recall | ✅ | ✅ — derived from the parsed document either way |
| Databases (E8 rows) | ✅ `meta.properties` | ✅ `properties` in frontmatter (YAML-typed) |
| Trash, conflict guard, live external-change pickup | ✅ | ✅ |
| Markdown export (PRD §4.4) | on-demand conversion | already Markdown |

### JSON format (`.note.json`)

A JSON envelope holding metadata plus the native BlockNote document. Why JSON is the fidelity-max format: [ADR 0001](../adr/0001-blocknote-json-canonical-note-format.md).

```json
{
  "version": 1,
  "meta": {
    "title": "Optional display title",
    "tags": ["project-x", "decisions"],
    "created": "2026-07-07T09:30:00Z",
    "updated": "2026-07-07T14:10:00Z"
  },
  "blocks": []
}
```

- `version` is the envelope schema version; core migrates older envelopes forward on read and never writes an older version.
- `blocks` is the untransformed BlockNote document (`editor.document`) — persisted exactly as the editor produces it, per BlockNote's own guidance for lossless storage.
- `meta` keys above are the v1 set (`title` falls back to filename without extension; `created` set once; `updated` touched on every write). Unknown `meta` keys are **preserved verbatim** on read/write so owners and agents can add their own.
- Tags live *only* in `meta.tags` (one fact, one home). Folder location lives *only* in the path.
- **Deterministic serialization:** pretty-printed, 2-space indent, fixed key order (`version`, `meta`, `blocks`), trailing newline — so an unchanged note produces a byte-identical file and git diffs stay reviewable.

### Markdown format (`.md`) (E12 ✓)

The **same envelope**, split across YAML frontmatter (the `meta` object plus `version`) and a Markdown body (the document). Not a minimal Obsidian-style header — carrying the full envelope keeps metadata semantics identical to JSON notes ([ADR 0013](../adr/0013-per-file-note-format-markdown-vaults.md)).

````markdown
---
version: 1
title: Optional display title
tags:
  - project-x
  - decisions
created: 2026-07-07T09:30:00Z
updated: 2026-07-07T14:10:00Z
---

# Heading

Body text with a [[wikilink]] and a diagram:

```mermaid
graph LR
  A --> B
```
````

- **Frontmatter is optional on read.** A `.md` file with no frontmatter is a valid note: title falls back to the filename, tags to empty, timestamps are seeded on first write. This is what lets an arbitrary Markdown folder open as a vault.
- **Malformed YAML** or a header that isn’t a mapping puts the desktop editor in recovery mode. The body remains readable and searchable with no inferred metadata. Full note reads and ordinary writes still reject the malformed header. An explicit repair validates the new header, backs up the original in the vault’s trash, checks the original hash again before the atomic rename and preserves the body byte for byte.
- **Unknown frontmatter keys are preserved verbatim** on read/write, exactly as unknown `meta` keys are in JSON — so an owner's or another tool's keys (Obsidian aliases, dataview fields) survive editing.
- **The body is the document.** It is parsed to blocks on read and re-rendered on write via the headless converter ([ADR 0003](../adr/0003-headless-markdown-conversion-server-util.md)) — the boundary loss ADR 0001 confines to import/export is, in a Markdown vault, accepted on every save. That is the trade, and it is why the capability matrix above exists.
- **Hard-wrapped prose is reflowed on read.** Most Markdown (and most agent output) wraps at 80–100
  columns; CommonMark says a single newline is a space, but BlockNote's parser keeps it — as a visible
  break inside a paragraph, and as a *nested child block* inside a list item. Core reflows the source
  first (`unwrapHardBreaks`), leaving fenced code, tables, headings, quotes, list structure, and
  explicit hard breaks (two trailing spaces or a backslash) alone. Consequence: saving a hard-wrapped
  note rewrites its paragraphs as single long lines — part of the normalization the format accepts.
- **Title never comes from an H1.** Filename (or frontmatter `title`) is the title, same rule as JSON; a leading heading stays body content.
- **No deterministic-byte guarantee.** The file is normalized to the converter's output on save; expect a one-time reformatting diff the first time the app writes an externally authored note.
- Database row values live under a frontmatter `properties` map, keyed by property id — the frontmatter equivalent of `meta.properties` (see Databases).

## Markdown import/export

Markdown is a first-class *interchange* format at every surface, independent of whether it is also the vault's resting format:

- **Write:** MCP/CLI/core accept note content as Markdown **or** BlockNote block JSON, caller's choice. Markdown is converted on write via BlockNote's parser (`tryParseMarkdownToBlocks`); unrecognised syntax degrades to plain text, never an error. Conversion runs **headless in core** via `@blocknote/server-util` so the CLI/MCP work with the app closed — mechanism and dependency rationale in [ADR 0003](../adr/0003-headless-markdown-conversion-server-util.md).
- **Read/export:** any note — or the whole vault — can be exported to Markdown on demand (`blocksToMarkdownLossy`). For a JSON note, export is a *view*: lossy by BlockNote's definition, acceptable because the JSON file remains the source of truth. For a `.md` note the exported body is its own content, so export is effectively a copy. Whole-vault export is the longevity guarantee (vault usable with the app gone) and is a tested, supported operation, not a nicety.
- **Format conversion** (E12 ✓, `convertNote` / `convertVault`) is distinct from export: it replaces a note's file with the other format in place (`brain convert`, or the desktop action), moving the original to trash and never overwriting a target. Both directions are supported, and the fidelity consequence is stated before it runs.
- Owned by [agent-integration](../guides/agent-integration.md): which MCP tools/CLI subcommands expose these formats.

## Diagrams

First-class in the UI, plain text content on disk ([PRD §3.7](../product/prd.md)): a diagram is a **code block** whose language tag selects the renderer — in the `blocks` array it is a BlockNote code block with `language: "mermaid"` and the diagram source as its text; in Markdown import/export it maps to a fenced code block (```` ```mermaid ````).

- No separate diagram files, no binary blobs — the diagram source is editable text inside the note, and agents write diagrams with the same tools they write prose (in either input format).
- The language-tag → renderer registry lives in the app layer; **the storage format never changes when a renderer is added**. v1 registry: `mermaid`. Candidates for later are tracked in [PRD §7.4](../product/prd.md#7-open-questions).
- Unknown language tags render as ordinary code blocks — never dropped.
- A diagram block untouched by an editing session must survive byte-identical in the JSON file (E7 acceptance criterion).

## Rules

Owner-defined agent conventions ([PRD §3.6](../product/prd.md)) live in `RULES.md` at the vault root — **plain Markdown, a deliberate exception to the note format**: its consumers are agents reading instructions verbatim, so it must stay directly readable without conversion. It is versioned with the vault and editable in the app (as raw text or via Markdown import/export). E6 may extend this to a `rules/` folder if one file gets unwieldy; record that change here first. How agents receive rules is owned by [agent-integration](../guides/agent-integration.md).

Distinct from that, `AGENTS.md` (also plain Markdown at the root) is the **app-maintained agent guide** — the filesystem *contract* (note envelope, folders/tags, reserved `.brain/`, `.order.json`, safe writes) that orients any agent working the folder directly. The app writes and version-refreshes it on vault open but never clobbers owner edits (a `<!-- second-brain:agent-guide vN managed:HASH -->` marker distinguishes an untouched app copy from one the owner changed). The same body is installable as a global Claude Code skill from Settings → Agent access ([ADR 0009](../adr/0009-agent-guide-and-installable-skill.md)). So: `AGENTS.md` = *how the vault works* (app owns), `RULES.md` = *the owner's conventions* (owner owns).

### Spreadsheet import

CSV/XLSX files can be imported straight into a database: columns come from the header row (types inferred — number, date, checkbox, select, url, text), each data row becomes a row-note, and multiple worksheets become a folder with one database per sheet. Large sheets are better imported as a single note table; the app recommends which. (XLSX is read with a `!ref`-range clamp — exported files often over-declare their dimensions, which otherwise makes parsing pathologically slow.)

## Wikilinks (E9 ✓)

Notes reference each other with `[[target]]` / `[[target|alias]]` written as **plain text inside the note document** — no special block or metadata ([ADR 0010](../adr/0010-wikilinks-plain-text-with-nondestructive-rendering.md)). Because a link is ordinary text, agents write it with zero schema knowledge, it survives Markdown export unchanged, and opening/editing a note never rewrites it (the app renders links via a non-destructive editor decoration, so the bytes on disk don't change).

- **Resolution (one rule, every surface):** `target` resolves to an exact vault path first (`People/Robert Kohler` → `People/Robert Kohler.note.json`, or `.md` in a Markdown vault — each known note extension is tried, with a case-insensitive fallback), then to a note with a unique matching filename or title (so bare `[[Robert Kohler]]` also works). Ambiguous bare names don't resolve; the full path always does. Format is irrelevant to resolution: a `.md` note and a `.note.json` note link to each other identically.
- **Backlinks and graph edges are derived, never stored** — computed by reading the notes (`collectVaultLinks`), so they rebuild from the files like every other derived view. A resolved link becomes a `link` edge in the knowledge graph (stronger than tag/semantic similarity).
- Owned by core `wikilinks.ts` (pure `parseWikilinks` / `resolveWikilink`) + `links.ts` (vault-wide scan). `[[Note#Heading]]` parses today but only the note resolves; sub-note anchors are future work.

## Multi-hop recall (E11 ✓)

Related notes beyond a single search hit are derived by walking the knowledge graph — **not stored**. Core `multiHopRecall` takes `GraphData` (from `buildGraph`: tag / semantic / wikilink edges) and a seed path; `recallRelated` builds that graph the same way as the desktop graph view (index + `collectVaultLinks`), then walks.

- **Result shape:** each hit has `distance`, `trail` (note paths from seed), and `via` (edge kinds/weights along the trail). Shortest path wins; hops default to 2 (cap 5).
- **Surfaces:** `brain recall`, MCP `recall`, desktop IPC + Related panel — all call core. Optional `kinds` filter (`link`, `tag`, `semantic`, `both`).
- No new tables or files; deleting the index and rebuilding reproduces equivalent recall (given the same notes and embedding model).

## Databases (E8 ✓)

A **database** is a folder that also contains a `database.json` descriptor; each note in that folder is a **row**. Storage rationale is [ADR 0004](../adr/0004-databases-as-folders-of-notes-with-schema.md); this is the format E8 builds to.

```
Projects/                     # a database folder
  database.json               # schema: property definitions + saved views
  acme-migration.note.json    # a row (a normal note)
  billing-rework.md           # a row in a Markdown vault — properties in frontmatter
```

- **Schema (`database.json`)** — documented, deterministically serialized JSON: an array of **property definitions** `{ id, name, type, options? }` (`type` ∈ `text | number | select | multiSelect | date | checkbox | url`; stable `id` so renaming a property never rewrites rows) plus saved **views** `{ name, type: "table" | "board", … }`. Views are presentation, not data.
- **Row values live in note metadata** — a row's typed values sit under `meta.properties` keyed by property id, alongside the v1 `meta` keys; the note body is the row's page content. In a Markdown-format row this is the frontmatter `properties` map (same keys, YAML-typed) — a database folder works the same in either format. Because a row *is* a note, the editor, hybrid search, Markdown export, watcher, and every agent/CLI/MCP tool operate on rows unchanged.
- **Index writes are batched.** A regular sync commits up to 128 changed notes at once. The embedding pass commits one page at a time. Unchanged text keeps its vector when metadata or paragraph order changes.
- **Indexing and link scans** use the format registry’s lightweight `readText` method. The desktop search process caches the link snapshot between changes.
- **Values are not authoritative in the index** — the derived index *caches* `meta.properties` so table/board views render fast, but the files remain the source of truth (rebuildable).
- **Markdown export** renders a row's properties as a small header block above its body, so exported rows stay readable with the app gone.
- Relations (row-to-row links) and rollups are deferred; they share the link graph explored by the search graph (§ below) and need their own design.

## Index schema (derived)

Core opens `.brain/index.db` with Node’s SQLite and a rollback journal ([ADR 0015](../adr/0015-built-in-sqlite.md)). The files contain everything needed to rebuild it. A normal restart checks file hashes and only starts a write transaction if something changed.

| Table | Holds | Notes |
|-------|-------|-------|
| `notes` | path, title, tags, content hash | one row per note; hash drives incremental reindex | ✓ |
| `chunks` | id, path, position, text | plain text extracted from blocks (no jsdom), split for retrieval granularity | ✓ |
| `chunks_fts` | FTS5 over chunk text (rowid = `chunks.id`) | keyword leg; `bm25()` rank + `snippet()` | ✓ |
| `embeddings` | chunk id, model, vector (float32 BLOB) | semantic leg; one row per chunk, keyed by chunk id; `model` stored so a model change re-embeds | ✓ |

Both legs have shipped. **Keyword:** text is extracted from block JSON directly (the desktop search process needs no jsdom), chunked to ≤ ~1000 chars, and searched with prefix-matched, ANDed tokens; results are distinct notes ranked by `bm25`, each with a highlighted `snippet` (matched terms wrapped in private-use markers, not `[` `]`). **Semantic:** when an embedding provider is configured ([ADR 0007](../adr/0007-embeddings-provider-config-and-vector-storage.md)), each chunk gets a vector (stored above); a query is embedded and compared by brute-force cosine. `hybridSearch` fuses the keyword and semantic rankings with Reciprocal Rank Fusion, falling back to keyword-only when embeddings are off or unavailable. Vectors are derived — deleting the index and rebuilding re-embeds from the files.

## Settings (app config, not vault data)

User preferences live in the app's config (per-machine `userData/config.json`), **not** in the vault — they're not note data and don't travel with an exported vault. Today: `theme`, `reduceTransparency`, and `embedding` — the semantic-search config `{ enabled, kind, configs }` where `kind` is the chosen provider (`builtin | ollama | lmstudio | openai | openai-compatible | bedrock`) and `configs` holds each provider's non-secret fields (base URL / model / region). The built-in provider defaults to EmbeddingGemma-300M. MiniLM and EmbeddingGemma 2 are also available. A user action downloads weights to `userData/models`. Background inference uses local files only. Existing full-precision Gemma caches retain their original prompts and model key. New 4-bit Gemma-300M installs use a `:q4-search` index key to keep their retrieval prompts separate. The database stores one vector per chunk, so switching between incompatible models can trigger another pass. Default is `enabled: false` (keyword only, no network). Providers are **adapters behind one interface** ([ADR 0008](../adr/0008-embedding-provider-adapters-and-discovery.md)); the owner picks and configures one in Settings → Semantic search, with local runtimes discovered by a "Scan this machine" probe. **Secrets** (API keys, AWS credentials) are **never** stored here in plaintext or in the vault — they're encrypted with the OS keychain (Electron `safeStorage`) and kept in a separate `secrets` map in the app config as ciphertext, decrypted in main and passed to the search process for the selected provider.

The per-device setting `backgroundIndexing` defaults to false. When enabled for a downloaded built-in model, a random session ID in `userData/background.session` lets the app stop the detached watcher on reopen. The watcher holds pending paths in memory and derives unfinished work from the normal index.

## Excalidraw scenes

A drawing is a standalone `.excalidraw` JSON scene. The tree marks it as `drawing`. It keeps the native scene elements, canvas settings and embedded files. Note conversion, Markdown export and database rows skip drawings. Search extracts the filename and visible text elements. Deleted labels and image data stay out of the index. As with notes, changing the file externally invalidates the editor’s hash. The editor saves conflicting edits in a separate drawing at the vault root.

### Living Collections (E15)

People and Projects are ordinary notes with titles and tags. A person path ends in ten hex digits derived from the source, account and exact sender (Outlook addresses are case folded). Project names designate shared destinations. An unrelated existing file, two formats at one path, links, missing previously managed targets or malformed content stop the write. A new note uses the vault default. Existing notes use their own extension. Markdown updates keep the old header fields and body bytes and insert source fields before the closing YAML fence. Rich notes retain their metadata and blocks. Files use private creation modes on POSIX and inherit the directory access controls on Windows.

In JSON metadata or Markdown frontmatter, `livingCollection` is a path fingerprint and each `LC-<24 hex digits>` field is a message reference derived from the account, sender and stable source ID. Its value records the contributor with identity suffix, source and UTC timestamp. Keep these fields when editing. They prevent replay after interruption or reinstallation. They are identifiers, not credentials. Source text is untrusted. Excerpts or agent summaries, links and writing-style counts are editable content. Source edits and deletions never propagate backwards.

#### Note schedules and audiences

The desktop stores version 1 `collections-<vault key>.json` in its local profile. The vault key depends on the root path and filesystem identity. Each job records its approved settings, connection binding, account and rules fingerprints, destination paths, pause state, timing, message keys, per-person counts and latest error. A SQLite lock serialises runs. External requests are short-lived files. Outlook credentials use OS-backed encryption. The managed WhatsApp bridge has a separate store shared across this app profile. Keep that store outside the vault.

WhatsApp audience snapshots hold the selection mode, included and excluded direct chat IDs, the baseline list, activation time in milliseconds and a masked account label. The baseline is the chosen set for explicit selection or all eligible direct chats seen at setup for a broader policy. A broad schedule can therefore store phone identifiers for excluded chats as well. Note schedules also remember the names and IDs of participating chats so a display name change does not split a person's notes.

| Mode | Eligible direct phone chats |
| --- | --- |
| `selected` | Only the chosen IDs. A fixed note collection can store individual senders in its spec. |
| `existing` | Only IDs in the approved baseline, minus exclusions. |
| `everyone` | Current and future chats, minus exclusions. Newly seen chats contribute messages after activation. |
| `new` | IDs outside the baseline whose earliest known message is later than activation, minus exclusions. |

The bridge stores the sender's numeric user ID and an outgoing flag on each row. A read transaction checks all origins in the exact chat before reading content. Incoming IDs must match the chat. The digest of any outgoing sender must match the verified linked account. Conflicting origins, including old or deleted rows, disqualify the thread. For new-only access, a delayed sync can reveal an earlier first message and prevent further processing.

A successful note run saves its checkpoint after all writes. A two-day overlap allows late entries within the approved history. Older late deliveries can be missed. Unchanged keys are skipped. A crash between file writes may leave some additions visible. Repair the cause and retry. Each note checks its own references independently. Removing a schedule or excluding someone preserves existing notes. Moving the vault requires new setup.

#### Reply permissions and recovery

In 0.7.0, the profile's `whatsapp-replies.db` contains these SQLite tables.

| Table | Contents and purpose |
| --- | --- |
| `policies` | Vault key, job ID, reservation, approved audience, connection, provider, policy and examples, rules digest, revision, timing, counters and delivery state. Overlapping audiences for the same account are checked across vaults in this profile. |
| `jobs` | Previous fixed-wording approvals. Migration moves these rows into disabled policies with no audience snapshot and clears the old table. The owner must remove and recreate each schedule. |
| `attempts` | Event digest, account-and-recipient digest and attempt time. These survive schedule removal and replacement to prevent repeat sends and enforce per-person limits. |
| `generated` | Event digest and hash of the proposed outgoing text. Matching text is omitted from future owner writing examples. Matching incoming lines can also be held to prevent reply loops. For older attempts without a hash, the example filter skips messages within five minutes of the attempt. |

The checkpoint advances before processing begins. A transaction records the attempt and marks the policy paused with uncertain delivery before writing to the socket. A successful acknowledgement clears that state. After an interruption, the owner must check WhatsApp before resuming. No queued backlog is sent. The ledger does not archive incoming messages, outgoing text or copied People note excerpts. The bridge itself stores messages.

The app uses a private `collection-integrity.key` to check reply policies and audience-based note schedules for isolated edits. **The schedule files and ledger are not encrypted.** They can contain personal details, examples and phone numbers. Protect the whole profile with OS access controls. Someone with full access to that profile also has the key. Pause schedules before backup or rollback. Restoring an older copy can lose delivery history. Never sync a live scheduler between machines.

Removing a job does not revoke Microsoft permissions, delete the WhatsApp store, unlink a device or remove an external task. See [setup and recovery](../guides/agent-integration.md#living-collections).
