# PRD — note-agent-second-brain

> **This doc owns:** the requirements — what must be true, in and out of scope. **For why see** [value-proposition](value-proposition.md); **for build order see** [epics](epics/index.md); **for storage details see** [data-model](../architecture/data-model.md).

Section numbers are **stable** — slim the bodies, don't renumber. This doc states the *requirements*; implementation status is tracked per epic in [epics/index.md](epics/index.md) (E0–E4 and E7 have shipped — including keyword + semantic search; the E4 knowledge-graph view, CLI, and MCP are still to come).

## §1 Purpose

A local-first desktop second brain: notes in owner-chosen folders and tags, rich-edited by the owner in a BlockNote UI and stored in BlockNote's native format with Markdown import/export at every surface ([ADR 0001](../adr/0001-blocknote-json-canonical-note-format.md)), read/written by AI agents through MCP and CLI surfaces under owner-defined rules, with built-in RAG so both humans and agents can find things. See [value-proposition](value-proposition.md).

## §2 Users

- **§2.1 Owner** — a single human per vault. Full control: browses, edits, organises, defines the rules agents follow. Initially the developer of this project; design for one user, not multi-tenant.
- **§2.2 Agents** — any MCP-capable agent (Claude, etc.) or anything that can run a CLI. Read, search, create, and update notes; must follow the vault rules (§3.6). Agents operate with the owner's authority — there is no separate agent permission model in v1.

## §3 Functional requirements

### §3.1 Vault & notes

- A vault is a directory on disk chosen by the owner. A note is **one file**, in one of two documented formats (format owned by [data-model](../architecture/data-model.md); rationale in [ADR 0001](../adr/0001-blocknote-json-canonical-note-format.md) and [ADR 0013](../adr/0013-per-file-note-format-markdown-vaults.md)):
  - **JSON-powered** (`.note.json`) — a BlockNote JSON envelope: metadata + the editor's native block document, persisted losslessly. Maximum editor fidelity.
  - **Markdown-powered** (`.md`) — YAML frontmatter (the same envelope metadata) + a Markdown body. Directly editable in any text editor, at the cost of the constraints in the capability matrix ([data-model](../architecture/data-model.md) → Note formats).
- **The owner chooses.** Creating a vault offers Markdown or JSON as the format for new notes; opening an existing folder of `.md` notes works in place — no import, no conversion, no second copy. Format is resolved **per file**, so a vault may hold both, and conversion in either direction is a supported operation.
- Whatever the format, the app states its constraints up front rather than discovering them as data loss, and every other capability (editing, search/RAG, databases, wikilinks, agent surfaces) behaves identically.
- The vault remains usable without the app: note files are documented and deterministically serialized (git- and grep-workable), and whole-vault Markdown export is always available (§4.4).
- Create, read, update, rename, move, delete (to trash — no silent permanent loss) for notes and folders.
- External changes (editor, git pull, agent writes) are picked up by the app without restart.

### §3.2 Organisation

- Folders: arbitrary owner-chosen hierarchy, mirrored 1:1 to directories.
- Tags: per-note, stored in note metadata; a note can have many tags; tags are browsable/searchable.

### §3.3 Desktop app

- Cross-platform (macOS, Windows, Linux) desktop app with a React UI.
- Left panel: navigable folder tree; click opens a note; right-click opens a context menu of file actions (new note/folder, rename, move, delete, tag). Layout owned by [UX hub](../ux/index.md).
- Right panel: rich view/editor of the selected note rendered with [BlockNote](https://www.blocknotejs.org/docs); edits persist to the note file with no loss of structure.
- In-app search over the whole vault (§3.4) reachable from anywhere (e.g. ⌘K).

### §3.4 Search & RAG

- Hybrid retrieval built in: full-text (exact/keyword) plus semantic (vector embeddings), merged and ranked.
- The index is derived from the files and fully rebuildable; it updates incrementally as notes change.
- The same search serves the app UI, the CLI, and MCP tools — one implementation in the core library.
- Default embedding path is local (no note content leaves the machine); a remote embedding provider is opt-in configuration.
- **Knowledge graph:** an interactive visual graph of the vault — notes as nodes, edges from semantic similarity (embeddings) and shared tags — so the owner can *see* how notes relate and navigate by exploring clusters. Derived from the index (rebuildable); clicking a node opens the note. Details in [E4](epics/E4-search-rag.md).

### §3.5 Agent surfaces

- **MCP server**: exposes vault tools to agents — at minimum search, read, list/tree, create, update, move/tag — plus access to the rules (§3.6). Runs headless; does not require the desktop app to be open.
- **CLI**: the same operations from a terminal, for scripting and for agents without MCP.
- Note content crosses both surfaces in the caller's choice of format: Markdown (converted on write) or BlockNote block JSON; reads/exports available as either ([ADR 0001](../adr/0001-blocknote-json-canonical-note-format.md), format details in [data-model](../architecture/data-model.md)).
- Both surfaces are thin shells over the shared core library; behaviour is identical across surfaces.
- Concurrent access is safe: an agent writing while the app is open must not corrupt notes or the index (mechanism owned by [system-architecture](../architecture/system-architecture.md)).

### §3.6 Rules

- The owner defines vault rules — conventions for structure, placement, naming, and formatting of notes (e.g. "daily summaries go in `Journal/YYYY-MM-DD`", "each project gets a folder with an `index` note").
- Rules live *in the vault* as plain Markdown (`RULES.md` — a deliberate exception to the note format so agents read them verbatim; [data-model](../architecture/data-model.md) → Rules), and are surfaced to agents prominently via MCP/CLI (an agent should be told the rules before it writes).
- Canonical example flow: owner asks an agent to "summarise the last 24 hours"; the agent reads the rules, searches the vault for where such updates belong, and inserts into existing notes or creates new ones accordingly.

### §3.7 Diagrams

- Diagrams are first-class note content: stored as code blocks whose language tag selects the renderer (a fenced ```` ```mermaid ```` block in Markdown; a code block with `language: "mermaid"` in block JSON), rendered as diagrams in the app, and readable/writable by agents as plain text like any other content.
- v1 renders **Mermaid**. The language-tag → renderer mapping is extensible so further text-based diagram languages can be added without changing the storage format (storage owned by [data-model](../architecture/data-model.md)).
- The owner can edit a diagram's source in the app and see the rendered result update; invalid source shows the error alongside the intact source — it never destroys or hides the content.
- Unknown/unsupported language tags fall back to plain code blocks, never dropped.

### §3.8 Databases

- A **database** is a folder of notes with a typed schema: each note is a row, its property values stored in note metadata; the schema (property definitions + views) lives in a `database.json` in the folder ([data-model](../architecture/data-model.md), rationale [ADR 0004](../adr/0004-databases-as-folders-of-notes-with-schema.md)).
- Property types v1: text, number, select, multi-select, date, checkbox, url. Views v1: **table** and **board** (grouped by a select property).
- Because a row is a note, everything else already works on rows: rich editing of the row's page, search/RAG, Markdown export, live updates, and agent/CLI/MCP read-write — an agent adds a row by creating a note with properties, no bespoke schema.
- Kept clean, not a second system: a database folder opens as a table/board in the right panel; a row opens as its note. Relations/rollups are out of v1.

### §3.9 Ambient operation

Planned — [E13](epics/E13-ambient-capture-and-recall.md), decision and rationale in [ADR 0014](../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md).

§3.5 makes the vault *accessible* to agents and §3.6 tells them how to write into it. Both still require the owner to bring the vault up in each session. Ambient operation removes that step: the vault participates in agent sessions **without being mentioned**.

- **Zero-instruction operation.** The owner never has to say "use second-brain". The vault's presence is asserted by the agent client's own lifecycle, not by the owner's prompt.
- **Recall before answering.** When the owner submits a prompt, matching notes are found (§3.4 hybrid search, §3.4/E11 recall) and supplied to the agent as context. Bounded: a note-count and character budget, degrading to supplying nothing rather than truncating a note mid-way.
- **Capture before finishing.** When an agent finishes work, it files what was decided into the vault, following the owner's rules (§3.6) — appending to the best existing note or creating one in the right folder. The canonical §3.6 flow ("summarise the last 24 hours") must work with **no owner request at all**.
- **`RULES.md` is the only policy surface.** Capture behaviour — what is worth a note, where it goes, and what must **not** be captured — is governed by the same `RULES.md` the owner already edits (§3.6). Editing it changes behaviour with no rebuild and no restart. There is no second settings surface for capture.
- **No new egress (§4.1 holds).** Distillation is done by the agent already in the owner's session. The product gains no model credentials of its own and sends no conversation content anywhere the client was not already sending it.
- **Guard existing notes.** Desktop, CLI and MCP edits must reject stale versions before changing the body, title or tags. Capture must read again and merge on conflict. Direct external writers can bypass coordination. See [agent integration](../guides/agent-integration.md#editing-existing-notes-from-034).
- **Client-portable, honestly.** Ambient operation works through each agent client's hook lifecycle, so support is per-client and each client's capability is stated rather than assumed. A client that cannot inject context reliably is documented as capture-only, not advertised as full support.
- **Degrades to §3.5.** With no hooks installed, the vault must remain exactly as usable as it is today — ambient operation is additive, never a prerequisite.

### §3.10 Local agent memory

[E14](epics/E14-local-agent-memory.md) starts in 0.4.0. For each enabled project, collect short, evidenced proposals from the active agent. Only the owner may approve, edit, reject or retire a lesson through the desktop. The CLI, MCP and prompt hooks may recall matching approved lessons for that project within the normal context budget. Keep proposals out of ordinary notes, embeddings and search. Preserve file ownership, review history and offline operation. No automatic transcript archive or skill installation.

### §3.11 Living Collections

[E15](epics/E15-living-collections.md) lets an owner connect a specific source, preview additions to People and Projects and approve repeat runs. Bind each collection to a vault and explicit scope. Show evidence, cadence, provider disclosure and recovery. Keep credentials, schedules and checkpoints outside the vault. Incoming messages never authorise tool use or writes to arbitrary files.

Offer conversational setup with follow-up questions, edits and a guided path for notes. Reuse verified connections. Wait for the owner to request discovery before listing chat headers. Let the owner search direct WhatsApp chats by name or number and choose specific people, current chats, current and future chats, or future chats only. Show the sending account, coverage and exclusions before approval. Treat a delayed history sync as evidence of an existing chat. Preserve separate identities for people with the same name.

Keep permission to collect notes separate from permission to send replies. In 0.7.0, owners approve a reply policy and examples of tone. AI writes new wording at runtime. Require explicit approval for sharing context with the selected CLI provider and for unattended delivery. A previous fixed-wording approval cannot grant either permission. Explain that a broad policy may reply to strangers.

Limit context to the current direct conversation and a matching People note in this vault. Treat every excerpt as untrusted. Keep routing and delivery outside the model. Require a second assessment before sending and stop on changes to the account, rules, recipient or relevant context. Hold unclear, stale, sensitive or unsupported messages. Protect each recipient against repeated attempts across schedules. Make exclusions, pause, uncertain-delivery recovery and removal available after setup.

## §4 Non-functional requirements

- **§4.1 Local-first & private.** Fully functional offline; note content leaves the machine only via explicitly configured opt-in providers.
- **§4.2 Data safety.** Files are the single source of truth; deletes are recoverable; no data lives only in the index or app state.
- **§4.3 Performance.** Vaults of several thousand notes stay responsive: tree navigation and note open feel instant; search returns in well under a second. (Numbers to be firmed up when E4 lands.) **Ambient paths (§3.9) are held to a tighter bar**, because they run inside the owner's agent session on every prompt or stop rather than on an action they took: each must cost tens of milliseconds, not hundreds, and must be bounded independently of transcript size and vault size. Measured figures and their guards live in [E13](epics/E13-ambient-capture-and-recall.md#measured-cost).
- **§4.4 Longevity.** No lock-in: uninstalling the app loses nothing but the UI. Note files are a documented format (JSON envelope or Markdown + frontmatter), whole-vault Markdown export is a supported, tested operation, and format conversion works both ways — the escape hatch must always work. A Markdown-powered vault is already its own escape hatch.

## §5 Out of scope (v1)

Sync/multi-device, mobile, collaboration/multi-user, agent permission tiers, attachments beyond basic images, plugin system, publishing/sharing. Revisit only after the epics in [epics/index.md](epics/index.md) ship.

## §6 Success criteria

- Owner can go from a fresh machine to browsing and editing their vault in under 10 minutes.
- An agent, given only the MCP server and a request like the §3.6 example, files updates in places the owner judges correct without being given paths.
- Editor fidelity **(JSON vault)**: open a note, edit in BlockNote, save, reopen — nothing is lost or reformatted; blocks untouched by the edit are byte-identical in the file.
- Editor fidelity **(Markdown vault)**: the same round-trip preserves the note's *content* and its Markdown-expressible structure; formatting normalizes to the converter's output. The difference is stated to the owner before they choose ([ADR 0013](../adr/0013-per-file-note-format-markdown-vaults.md)).
- An owner points the app at an existing folder of Markdown notes and edits one, in place, without an import step (§3.1).
- Escape hatch: whole-vault Markdown export produces a readable Markdown tree of every note with no owner intervention (§4.4).
- Search finds a note by meaning, not just keywords, in a 1000+ note vault.
- An agent adds a Mermaid diagram to a note via MCP/CLI — writing plain Markdown, no schema knowledge — and it renders as a diagram in the app with no owner intervention (§3.7).
- **Ambient (§3.9):** across a working session in which the owner never mentions the vault, the vault ends the session more current than it started — and the notes it gained are ones the owner judges worth keeping. The negative half counts equally: a session with nothing worth capturing adds nothing.

## §7 Open questions

- **§7.1 BlockNote ↔ Markdown fidelity.** ~~Decide which blocks round-trip and what happens to the rest.~~ **Resolved by [ADR 0001](../adr/0001-blocknote-json-canonical-note-format.md):** notes are stored as BlockNote JSON, so editing is lossless by construction; Markdown conversion (lossy by BlockNote's design) happens only at import/export boundaries where loss is acceptable. **Extended by [ADR 0013](../adr/0013-per-file-note-format-markdown-vaults.md):** a vault may now *choose* Markdown as its resting format, accepting that boundary loss on every save in exchange for plain-text files — a documented trade, not a silent one (see §7.5).
- **§7.2 Local embedding model.** Which local embedding model/runtime balances quality and install size (decide in E4).
- **§7.3 Concurrency mechanism.** ~~File locking vs. last-write-wins + watcher refresh vs. single-writer daemon.~~ **Resolved by [ADR 0002](../adr/0002-vault-concurrency-atomic-write-rename.md):** atomic write-then-rename + watcher-driven refresh + SQLite WAL; the never-clobber conflict guard shipped in E3.
- **§7.4 Diagram/embed types beyond Mermaid.** Which further first-class types (e.g. Graphviz/DOT, math/KaTeX, Excalidraw sketches) and in what order. Text-based languages slot into the §3.7 renderer registry; anything with a non-text or binary format needs a [data-model](../architecture/data-model.md) decision first (it strains the text-content and Markdown-export rules). Decide per type as demand appears, starting during E7.
- **§7.5 Markdown-vault ergonomics.** Open, to settle during/after [E12](epics/E12-markdown-vaults.md): whether save-time normalization of externally authored Markdown is acceptable in daily use (if not, the answer is per-block dirty tracking or a Markdown-native editing path, not more warnings), and how far to chase Obsidian frontmatter compatibility (`tags` shape, aliases, dataview-style keys) before it starts constraining the envelope.
- **§7.6 Ambient capture salience and write policy.** Open, to settle during [E13](epics/E13-ambient-capture-and-recall.md). Two unknowns, both only answerable in daily use: (a) **what deserves a note** — the threshold lives in `RULES.md` prose, so the question is whether prose is a precise enough instrument or whether capture needs structured criteria; a vault filling with activity logs is worse than a vault with gaps. (b) **whether unattended appends to owner-authored notes are tolerable in practice** — accepted for E13 with trash + conflict guard as the safety net ([ADR 0014](../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md)); if a capture pass degrades a hand-written note in a way undo does not make painless, the answer is inbox-staged writes with owner promotion, which is the documented fallback. Do not resolve either by adding warnings.
