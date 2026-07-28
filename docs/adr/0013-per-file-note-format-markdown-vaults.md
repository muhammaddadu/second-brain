# 0013. Dispatch note format per file; let a vault default to Markdown or JSON

**Status:** accepted
**Date:** 2026-07-28
**Deciders:** Muhammad Dadu (owner)

## Context

[ADR 0001](0001-blocknote-json-canonical-note-format.md) made BlockNote JSON the canonical note format and Markdown an import/export format only. It ranked "git-friendliness / human readability of raw files" explicitly *below* zero editor data loss, and closed with a **revisit** condition: *"…or direct text-editor editing of notes becomes a real user requirement rather than a nice-to-have."*

That condition has now been met from two directions. First, people arrive with an **existing folder of Markdown notes** (Obsidian, Foam, a `docs/` tree, a repo wiki) and want to open it in this app and edit it — not import it, not convert it, not fork it into a second copy. Second, owners who work in a terminal want notes they can `grep`, `sed`, and read in a diff without an export step. A JSON-only vault answers both with "convert first, and your files stop being Markdown" — which forecloses the vault the user already has.

Doing nothing means the product only ever works on vaults it created. That is the wrong shape for a tool whose premise is *the files on disk are yours* ([PRD §4.4](../product/prd.md#4-non-functional-requirements)). What must be decided is how a second on-disk format enters a codebase built around one — and how much of the JSON vault's guarantee an owner gives up by choosing Markdown.

## Decision Drivers

1. **Open an existing Markdown folder and edit it — no conversion, no migration step.** The new requirement; everything else is subordinate to it.
2. **One source of truth per note.** No mirror files, no fidelity sidecar caches, no "which copy wins" question (the rule that killed options 3 and 4 of ADR 0001).
3. **Zero regression for JSON vaults.** An owner who never opts in must keep ADR 0001's byte-exact fidelity guarantee untouched.
4. **Honest, visible capability difference.** Markdown's constraints are structural; the owner must be told what they are, not discover them by losing a nested block.
5. **One implementation in core; surfaces stay thin** (AGENTS.md → Architecture Rules).
6. **Survive messy reality.** Real folders mix things: a stray `.md` in a JSON vault, a half-converted tree, a note an agent wrote in the other format. No arrangement of files may make a note invisible.

## Options Considered

### Option 1: Status quo — JSON only, Markdown at import/export

Keep one resting format; tell owners of Markdown folders to import.

- Good: no new code, no second format to test, ADR 0001's fidelity guarantee stays absolute.
- Good: one answer to "what is a note file", which keeps the agent guide (`AGENTS.md`) and every doc simple.
- Bad: fails driver 1 outright — importing a Markdown vault produces a *second, diverging copy*, and the owner's original folder stops being the thing the app edits.
- Bad: leaves the app unable to work with the largest existing corpus of personal notes in the world.

### Option 2: Exclusive per-vault format mode

The vault marker records `json` **or** `markdown`; core reads and writes only that extension and ignores (or errors on) the other.

- Good: simplest mental model — "this is a Markdown vault" — and the smallest test matrix.
- Good: a stray file can never quietly change a vault's behaviour, because there is only one legal extension.
- Bad: fails driver 6 — a mixed folder either hides notes or refuses to open, which is exactly what a partially converted or agent-written vault looks like.
- Bad: makes format change a **whole-vault migration** with an all-or-nothing failure mode, rather than a per-note operation that can be done incrementally and interrupted safely.

### Option 3: Per-file dispatch by extension, with a vault-level default for new notes (chosen)

A note's format is determined by its own extension; the vault marker records only which format **new** notes get. Core holds a format registry (extension → parse/serialize), the same table pattern `import-file.ts` already uses for converters.

- Good: satisfies driver 1 with no migration at all — an unmarked folder full of `.md` files is a working vault the moment it's opened, and the files stay Markdown.
- Good: satisfies driver 6 — a mixed vault is *normal*, so conversion is per-note, resumable, and never leaves the vault in an unopenable state.
- Good: keeps drivers 2, 3, 5 — one file per note either way; the JSON adapter is today's `envelope.ts` unchanged; everything above `NoteEnvelope` (search, embeddings, graph, recall, databases, trash, watcher, conflict guard) is format-blind and untouched.
- Bad: "what format is my vault?" gains a caveat — the honest answer is per-file, so the UI must show a note's format and the docs must explain the default-vs-actual distinction.
- Bad: every place that recognises a note file must consult a *list* of extensions rather than one constant, and wikilink resolution must try each — more branching in `tree.ts`, `wikilinks.ts`, `import-export.ts` and the renderer.

### Option 4: JSON canonical with an auto-synced `.md` mirror

Already considered and rejected as option 3 of [ADR 0001](0001-blocknote-json-canonical-note-format.md); re-listed because it is the obvious "have both" answer.

- Good: a browsable Markdown tree at all times with zero cost to editor fidelity.
- Bad: fails driver 2 — two files per note and a de-facto second source of truth, so edits to the mirror must be lossily re-imported or silently discarded.
- Bad: fails driver 1 anyway — the owner's existing Markdown files become *derived output*, not the notes.

## Decision & Rationale

Chosen option: **Option 3 — per-file dispatch by extension, with a vault-level default format for new notes.**

It is the only option that satisfies driver 1 without a migration and driver 6 without a special case, while leaving drivers 2, 3 and 5 exactly as ADR 0001 left them: one file per note, JSON fidelity untouched for anyone who doesn't opt in, and a single conversion seam in core.

- Option 1 rejected because it fails driver 1: import makes a copy, and the owner's folder is no longer the vault.
- Option 2 rejected because it fails driver 6: mixed folders are the normal state of a real or mid-conversion vault, and hiding notes to preserve a tidy mental model is the wrong trade.
- Option 4 rejected because it fails driver 2 (two sources of truth) *and* driver 1 (the owner's Markdown becomes derived output).

Three sub-decisions follow from the choice and are settled here rather than left to implementation:

- **Markdown notes carry the full envelope in YAML frontmatter** (`version`, `title`, `tags`, `created`, `updated`, `properties`), not a minimal Obsidian-style header. Metadata semantics then match JSON notes exactly, so timestamps don't silently degrade to filesystem `mtime` (which every checkout, sync, and `cp` rewrites) and E8 row properties have a defined home. Cost: every note carries a header block and the files look app-owned rather than format-neutral. Unknown frontmatter keys are preserved verbatim, as unknown `meta` keys already are.
- **Lossiness is disclosed once per vault, not policed per save.** Markdown mode re-serializes the whole document through BlockNote's lossy converter on every save; detecting that per write is precisely the "detect-and-warn machinery around every save" ADR 0001 rejected, and it doubles conversion cost on the autosave path. Instead a Markdown vault shows a one-time notice on first open/create, and [data-model](../architecture/data-model.md) carries the capability matrix. The constraint is structural, so it is documented as a property of the format rather than reported as an incident.
- **Conversion is a first-class operation, both directions** (`brain convert`, and a desktop action), because per-file dispatch makes it cheap and because an owner who starts in JSON must have a way out that isn't "export to a second tree". Conversion writes the new file, moves the old one to trash, and states the fidelity consequence before running.

## Consequences

- **Easier:** an existing Markdown folder opens and edits with no import step; notes are `grep`/`sed`/diff-able and readable on GitHub in a Markdown vault; conversion is incremental and resumable; adding a third note format later is one registry entry.
- **Harder:** the note-format seam becomes **async** (`markdownToBlocks` needs the headless editor from [ADR 0003](0003-headless-markdown-conversion-server-util.md)), so `readNote`/`writeNote` can no longer be backed by a pure sync parse; `NOTE_EXTENSION` stops being a single constant and becomes a registry the renderer must be told about; core gains a YAML dependency; the vault marker becomes read-write rather than write-once; the in-vault agent guide (`AGENTS.md`, [ADR 0009](0009-agent-guide-and-installable-skill.md)) must describe whichever format the vault defaults to; the test matrix roughly doubles for note I/O.
- **Neutral / to watch:** PRD §6's "blocks untouched by an edit are byte-identical in the file" acceptance criterion holds **only for JSON vaults** — the Markdown equivalent is a weaker "content survives; formatting normalizes". Markdown vaults will also produce noisier diffs than expected on first save of an externally authored note, as the file is normalized to the converter's output shape. Frontmatter in a vault shared with Obsidian is a compatibility surface worth watching (`tags` list shape especially).
- **Revisit if:** the normalization-on-save behaviour proves unacceptable in practice (which would point at either per-block dirty tracking or a Markdown-native editing path instead of BlockNote round-tripping), if BlockNote's Markdown converter gains lossless round-tripping (which would collapse the capability matrix), or if mixed-format vaults turn out to confuse owners more than they help — in which case Option 2's exclusivity can be layered on top as a vault setting without changing the storage.

## Links

- Amends (does not supersede): [ADR 0001](0001-blocknote-json-canonical-note-format.md) — its revisit condition is what triggered this record; JSON stays canonical for JSON vaults
- Conversion mechanism: [ADR 0003](0003-headless-markdown-conversion-server-util.md)
- Formats, frontmatter, and the capability matrix: [data-model](../architecture/data-model.md)
- Agent-facing consequences: [agent-integration](../guides/agent-integration.md)
- Build plan: [E12](../product/epics/E12-markdown-vaults.md)
- BlockNote docs: [Markdown export (lossy)](https://www.blocknotejs.org/docs/features/export/markdown), [Markdown import](https://www.blocknotejs.org/docs/features/import/markdown)
