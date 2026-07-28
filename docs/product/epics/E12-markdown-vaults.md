# E12 — Markdown-powered vaults

> **This doc owns:** the acceptance state of per-file note formats and Markdown vaults. **Index:** [epics](index.md). **Decision:** [ADR 0013](../../adr/0013-per-file-note-format-markdown-vaults.md). **Formats & capability matrix:** [data-model](../../architecture/data-model.md) → Note formats. **Agent usage:** [agent-integration](../../guides/agent-integration.md).

**Status:** Done (2026-07-28) · **Depends on:** E0 (vault core), E2 (editor + Markdown conversion), E3 (file actions), E8 (databases — row properties in frontmatter) · **PRD:** §3.1 (vault & notes), §4.4 (longevity), §7.5

## Goal

A vault can be **Markdown-powered** as well as JSON-powered. The owner can open a folder of existing `.md` notes and read/edit it in place — no import, no conversion, no second copy — and can choose which format new notes get when creating a vault. A note's format is decided by its own extension ([ADR 0013](../../adr/0013-per-file-note-format-markdown-vaults.md)), so mixed vaults work and conversion is per-note and resumable.

Markdown mode is a deliberate trade, not a downgrade in disguise: the capability matrix in [data-model](../../architecture/data-model.md) is the contract, and the app states the difference once, up front.

## Deliverables

- **Core — format seam**
  - `note-format.ts`: a registry mapping extension → `{ extension, parse, serialize }`, plus `isNoteFile(name)` / `noteFormatFor(path)`. JSON adapter wraps today's `envelope.ts` (unchanged); Markdown adapter is new. Async, because Markdown conversion needs the headless editor ([ADR 0003](../../adr/0003-headless-markdown-conversion-server-util.md)).
  - `frontmatter.ts`: pure YAML-frontmatter split/join (`---` fenced), unknown keys preserved verbatim, colocated unit tests.
  - `markdown-note.ts`: envelope ⇄ `.md` file (full envelope in frontmatter per ADR 0013, body via `markdownToBlocks`/`blocksToMarkdown`).
  - `paths.ts`: `NOTE_EXTENSIONS` list (`.note.json`, `.md`); `NOTE_EXTENSION` stays the JSON extension; `noteDisplayName` strips any known extension. Still Node-free so the renderer can value-import it.
  - `vault.ts`: `openVault(root, { defaultFormat })`; note-path resolution accepts any known note extension; `readNote`/`writeNote` dispatch by extension; create/rename/title-rename use the vault default.
  - `tree.ts`, `import-export.ts`, `wikilinks.ts`, `import-file.ts`: extension-agnostic (wikilink resolution tries each extension; export strips whichever it finds).
  - Vault marker becomes read-write: `readVaultMarker` / `setDefaultNoteFormat`; `initVault(root, { defaultFormat })`; `detectVaultFormat(root)` for unmarked folders (contains `.md` and no `.note.json` → markdown).
  - `convert.ts`: `convertNote(vault, path, toFormat)` and `convertVault(vault, toFormat, onProgress)` — write new file, old file to trash, never overwrite a target.
- **Desktop**
  - Format choice on the welcome screen's "Create a new vault" (Markdown / JSON, with the trade stated in one line).
  - Auto-detect on "Open an existing folder…" — a folder of `.md` files opens as a Markdown vault.
  - One-time Markdown-vault notice (dismissible, per vault) explaining save-time normalization; link to the capability matrix.
  - `VaultInfo` carries `defaultFormat`; `FolderTree` / `WikilinkOverlay` use the extension-agnostic helpers; note view shows a note's format.
  - Settings: default format for new notes; "Convert vault to Markdown/JSON…" with an explicit fidelity confirmation and progress.
- **CLI:** `brain init --format markdown|json`; `brain convert <path>|--all --to markdown|json`; every existing subcommand works on `.md` notes unchanged.
- **MCP:** `create_note` honours the vault default (optional `format` argument); tool descriptions and the seeded vault rules state the vault's format.
- **Agent guide:** `agent-guide.ts` renders the format the vault actually uses (envelope-in-frontmatter for Markdown vaults), version bumped so existing vaults refresh ([ADR 0009](../../adr/0009-agent-guide-and-installable-skill.md)).
- **Robustness (added after the first real-folder test):** shared ignore rule for non-content directories, and a cheap metadata+text read for the two full-vault scans. See `LEARNINGS.md` — a two-file E2E fixture could not catch either.
- **Docs:** ADR 0013; data-model → Note formats + capability matrix + marker schema; PRD §3.1/§4.4/§7.5; agent-integration; glossary; this epic.

## Acceptance criteria

### Functional

- [x] A note's format is resolved from its extension; `.note.json` and `.md` notes coexist in one vault and both appear in the tree. — `note-format.test.ts`, `markdown-vault.test.ts` (mixed-vault wikilink case)
- [x] Frontmatter round-trips: parse → serialize of an unchanged `.md` note preserves `meta` (including unknown keys) and produces stable output. — `frontmatter.test.ts` (18 cases), `note-format.test.ts`
- [x] A `.md` note with **no** frontmatter parses (title from filename, empty tags, timestamps seeded on first write) — an arbitrary Markdown folder is readable. — `note-format.test.ts`, `markdown-vault.test.ts`
- [x] Full lifecycle on a Markdown vault: create → read → edit blocks → rename → move → trash, all through the same core API as JSON. — `markdown-vault.test.ts`
- [x] `openVault`/`initVault` carry a default format; the marker persists it; `detectVaultFormat` infers Markdown for an unmarked folder of `.md` files (and ignores `RULES.md`). — `markdown-vault.test.ts`
- [x] Search, embeddings, graph, and multi-hop recall work on a Markdown vault with no format-specific code. — `markdown-derived.test.ts` (this caught `search.ts` parsing notes directly — see LEARNINGS)
- [x] An E8 database works in a Markdown vault: row properties live in frontmatter, `listRows` reads them, export renders the property header. — `markdown-derived.test.ts`
- [x] Wikilinks resolve across formats — `[[Foo]]` finds `Foo.md` or `Foo.note.json`; the link text never names a format. — `wikilinks.ts`, `markdown-vault.test.ts`, `markdown-derived.test.ts`
- [x] Conflict guard (`updateNoteBlocksGuarded`) behaves identically for `.md` notes; the watcher reindexes any note format (`isNoteFile`). — `markdown-vault.test.ts`, `main/index.ts`
- [x] Markdown export of a `.md` note is content-identical to its body (no double conversion artifacts). — `markdown-vault.test.ts`
- [x] `convertNote`/`convertVault` convert both directions, trash the original, refuse to overwrite, are idempotent when already in the target format, preserve timestamps, report per-note failures, and move the vault default. — `markdown-vault.test.ts`
- [x] Documented fidelity: tests assert the *known* Markdown losses (block ids, nested non-list children, text colour) and the *known* survivals (every common block type, bold/italic, Mermaid code blocks, wikilinks, tags, properties, timestamps) so the capability matrix is proven, not asserted in prose. — `fidelity.test.ts`
- [x] JSON vaults are unchanged: all 135 pre-existing core tests pass, and an unchanged JSON note is still byte-identical on rewrite. — existing suites, `note-format.test.ts`
- [x] CLI `brain init --format`, `brain convert <path>|--all --to`, and extension-free `brain create` exist and go through core. — `run.test.ts`
- [x] MCP creates notes in the vault's default format from a bare path, and reads/updates/searches `.md` notes unchanged. — `markdown-vault.test.ts` (mcp)
- [x] The in-vault `AGENTS.md` describes the vault's own format, and refreshes when the vault's format changes. — `agent-guide.test.ts`
- [x] Nothing inside an ignored directory can be read or written by any surface — enforced at the path trust boundary (`resolveInVault`), not just hidden from the tree. `.git` is named explicitly so relaxing the dot-directory rule can't re-expose it. — `markdown-vault.test.ts`
- [x] Hard-wrapped Markdown reflows on read, so a wrapped sentence renders as one paragraph and a wrapped list continuation stays in its item — leaving fenced code, tables, headings, quotes, nested lists, and explicit hard breaks intact. — `note-format.test.ts`
- [x] Non-content directories are skipped by the tree, the watcher, and format detection at any depth — dot-dirs (`.git`, `.obsidian`) and `node_modules`/`vendor`/`target`/`__pycache__`/`venv` — via one shared predicate. Without this, opening a project folder lists thousands of dependency `README.md` files as notes. — `tree.test.ts`, `watcher.test.ts`
- [x] Derived views (search index, vault-wide link scan) read notes via the format registry's cheap `readText` — no Markdown→blocks conversion per note — so a 1000-note Markdown vault indexes and link-scans like a JSON one instead of blocking the main process for seconds. — `search-perf.test.ts`, `note-format.test.ts`
- [x] Lint / typecheck / unit tests / build pass (250 unit tests across 5 packages; `pnpm lint && pnpm typecheck && pnpm test && pnpm build`).

### E2E validation

- [x] Desktop: point the app at a pre-seeded folder of plain `.md` files (no `.brain/`), open a note, edit it — the edit persisted, the file is still `.md`, and no JSON note appeared beside it. — `e2e/markdown-vault.spec.ts`
- [x] Desktop: create a new vault with Markdown selected → the starter notes are `.md`, the marker records it, `AGENTS.md` describes Markdown; the notice appears once and not again after dismissal. — `e2e/markdown-vault.spec.ts`
- [ ] Desktop: convert a JSON vault to Markdown from settings → tree still lists every note, notes open, originals are in trash. **Gap:** the Settings UI + IPC ship and are covered by core/CLI tests, but no E2E drives the settings conversion flow yet.
- [x] CLI in-process: `brain init --format markdown` then `create`/`search`/`read` — the created file is `.md` with frontmatter and is found by search. — `run.test.ts`
- [x] MCP: create a note in a Markdown vault from a bare path, read it back as Markdown, update it, and search it. — `packages/mcp/src/markdown-vault.test.ts`

## Notes

- **Not** a mirror or sidecar scheme — one file per note in both modes ([ADR 0013](../../adr/0013-per-file-note-format-markdown-vaults.md) driver 2).
- PRD §6's "blocks untouched by an edit are byte-identical" criterion is a **JSON-vault** guarantee; the Markdown equivalent is "content survives, formatting normalizes". Keep both statements together wherever fidelity is described.
- Frontmatter is a compatibility surface with Obsidian and friends; prefer their conventions where they don't conflict with the envelope (`tags` as a YAML list).
- Marketing (`apps/web`) may describe Markdown vaults only after this epic ships.
