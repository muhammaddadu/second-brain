/**
 * The agent guide (ADR 0009): an app-maintained `AGENTS.md` at the vault root that tells any AI
 * agent how to work with the vault *directly through the filesystem* — the on-disk contract (note
 * envelope, folders/tags, reserved dirs, safe writes) plus a pointer to the owner's RULES.md. It is
 * versioned and refreshed as the app gains features, but never clobbers an owner's edits. The same
 * body is also packaged as an installable agent skill (see the desktop app's skill install).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile } from './atomic.js';
import {
  AGENT_GUIDE_FILE,
  AGENT_MEMORY_FILE,
  DEFAULT_NOTE_FORMAT,
  type NoteFormatId,
} from './paths.js';
import type { Vault } from './vault.js';

/** Bump when the guide body changes so existing (unmodified) vault copies auto-refresh. */
export const AGENT_GUIDE_VERSION = 5;

const MARKER = /<!-- second-brain:agent-guide v(\d+) managed:([a-f0-9]+) -->/;

/**
 * The parts of the guide that differ by note format (ADR 0013). A vault's guide describes the format
 * that vault actually uses, so an agent reading it never has to guess; the shared contract (folders,
 * tags, wikilinks, databases-as-folders, safe writes) is identical either way.
 */
interface FormatChapter {
  /** Row for the "File types" table. */
  fileTypeRow: string;
  /** The "Note format" section body. */
  noteFormat: string;
  /** The database row example. */
  databaseRow: string;
  /** How to create a note file. */
  create: string;
  /** How to update one. */
  update: string;
  /** The "Finding things" opening line. */
  scanning: string;
  /** The longevity note. */
  longevity: string;
}

const JSON_CHAPTER: FormatChapter = {
  fileTypeRow:
    '| `*.note.json` | A **note** — a JSON envelope (below). One per file, any folder/depth. |',
  noteFormat: `Each note is a JSON envelope:

\`\`\`json
{
  "version": 1,
  "meta": { "title": "Optional title", "tags": ["ideas"], "created": "2026-07-09T12:00:00Z", "updated": "2026-07-09T12:00:00Z" },
  "blocks": []
}
\`\`\`

- \`meta.tags\` is a flat string array; tags cross folders. \`meta.title\` falls back to the filename if omitted.
- Unknown \`meta\` keys are preserved — you may add your own, but don't drop existing ones when updating.`,
  databaseRow: `\`\`\`json
// Projects/Launch.note.json  → a row
{ "version": 1, "meta": { "title": "Launch", "properties": { "p_status": "Todo", "p_due": "2026-08-01" } }, "blocks": [] }
\`\`\``,
  create:
    'write a new `<Title>.note.json` in the target folder with the envelope above. The app picks it up live.',
  update:
    'read the file, change `blocks` and/or `meta`, keep the rest, and write it back. Preserve `meta.created`; refresh `meta.updated`.',
  scanning:
    'Every note is plain JSON, so you can search titles, tags, and text by scanning `.note.json` files.',
  longevity:
    'Notes are documented, deterministic JSON and export to Markdown, so anything you write stays usable without this app.',
};

const MARKDOWN_CHAPTER: FormatChapter = {
  fileTypeRow:
    '| `*.md` | A **note** — YAML frontmatter + a Markdown body (below). One per file, any folder/depth. |',
  noteFormat: `This is a **Markdown-powered vault**: each note is a \`.md\` file whose metadata lives in YAML frontmatter and whose body is ordinary Markdown.

\`\`\`markdown
---
version: 1
title: Optional title
tags:
  - ideas
created: 2026-07-09T12:00:00Z
updated: 2026-07-09T12:00:00Z
---

# Heading

A sentence, a [[wikilink]], and a fenced \\\`\\\`\\\`mermaid diagram.
\`\`\`

- \`tags\` is a YAML list; tags cross folders. \`title\` falls back to the filename if omitted. A leading \`#\` heading is body content, **not** the title.
- Frontmatter is optional — a plain \`.md\` file with no header is a perfectly valid note.
- Unknown frontmatter keys are preserved — you may add your own, but don't drop existing ones when updating.
- **The body is Markdown, so just write Markdown.** You never need to hand-write block JSON in this vault.`,
  databaseRow: `\`\`\`markdown
<!-- Projects/Launch.md  → a row -->
---
version: 1
title: Launch
properties:
  p_status: Todo
  p_due: 2026-08-01
---

Row page content goes here.
\`\`\``,
  create:
    'write a new `<Title>.md` in the target folder — frontmatter (optional) then a Markdown body. The app picks it up live.',
  update:
    'read the file, change the body and/or frontmatter, keep the rest, and write it back. Preserve `created`; refresh `updated`.',
  scanning:
    'Every note is plain Markdown, so you can `grep` titles, tags, and text across `.md` files directly.',
  longevity:
    'Notes are plain Markdown with documented frontmatter, so anything you write stays usable without this app — no export step needed.',
};

const CHAPTERS: Record<NoteFormatId, FormatChapter> = {
  json: JSON_CHAPTER,
  markdown: MARKDOWN_CHAPTER,
};

/** The guide body — the on-disk contract an agent needs to read and write notes safely. */
function guideBody(format: NoteFormatId = DEFAULT_NOTE_FORMAT): string {
  const chapter = CHAPTERS[format];
  return `# Working with this vault (for AI agents)

This folder is a **Second Brain** vault. You can read, search, create, and update notes here **directly as files** — no special API required. Follow the contract below so your changes stay safe and visible to the app.

## File types in a vault

| File | What it is |
|------|------------|
${chapter.fileTypeRow}
| \`database.json\` | Marks its folder as a **database**; holds the typed column schema + views (see Databases). |
| \`RULES.md\` | The owner's conventions — **read and follow it** before writing. |
| \`AGENTS.md\` | This guide. Not a note. |
| \`${AGENT_MEMORY_FILE}\` | Private project review history. Leave this file to the app. In enabled projects, use \`propose_memory\` or \`brain memory propose\` for verified lessons and \`recall_memory\` or \`brain memory recall\` for approved guidance. |
| \`.order.json\` | Optional per-folder manual sort order (JSON array of child names). Safe to ignore. |
| \`.brain/\` | Reserved app state (vault marker, trash, derived search index). **Never read or write inside it.** |

Directories the vault ignores entirely — not notes, not indexed, not watched: **any dot-directory** (\`.git\`, \`.obsidian\`, \`.brain\`, …) and \`node_modules\`, \`vendor\`, \`target\`, \`__pycache__\`, \`venv\`. Don't create notes there and don't expect files there to appear in the app.

A vault may contain **both** note formats — a note's format is its file extension, and \`.brain/vault.json\` records which format new notes get. Read whichever a file is; create new notes in this vault's format (below).

## Note format

${chapter.noteFormat}

### Note content (the underlying block model)

The app edits notes as a **BlockNote** document — an array of block objects. In a JSON note that array *is* the file's \`blocks\`; in a Markdown note it is parsed from the body. Common shapes:

\`\`\`json
[
  { "type": "heading", "props": { "level": 1 }, "content": [{ "type": "text", "text": "Title", "styles": {} }] },
  { "type": "paragraph", "content": [{ "type": "text", "text": "A sentence.", "styles": {} }] },
  { "type": "bulletListItem", "content": [{ "type": "text", "text": "A point", "styles": {} }] },
  { "type": "codeBlock", "props": { "language": "mermaid" }, "content": [{ "type": "text", "text": "graph TD; A-->B;", "styles": {} }] }
]
\`\`\`

- Inline text lives in \`content\` as \`{ "type": "text", "text": "…", "styles": {} }\`; \`styles\` may include \`bold\`/\`italic\`/etc.
- A \`codeBlock\` with \`props.language: "mermaid"\` renders as a diagram; other languages render as code.
- If you'd rather not hand-write blocks, the **CLI/MCP accept Markdown** and convert it for you.

### Linking notes (wikilinks)

Write \`[[Folder/Note]]\` or \`[[Note Title]]\` as plain text anywhere in a note's content. The app renders it as a clickable link (resolved by exact path, then unique title) and shows it as a **backlink** on the target. It's just text — no special syntax, and a link never names a note's format (\`[[Alpha]]\` finds \`Alpha.md\` or \`Alpha.note.json\`).

### Multi-hop recall (related notes)

Notes are also connected by **shared tags** and (when embeddings are configured) **semantic similarity**. From a seed note, walk those connections with the CLI/MCP:

- \`brain recall <path> [--hops 2] [--kinds link,tag] [--json]\`
- MCP tool \`recall\` with the same options

Use this after search when you need context beyond the closest match (e.g. person → preference → project). Prefer \`kinds=link,tag\` when similarity edges would be noisy. The desktop app shows the same walk under **Related** on a note.

## Databases

A folder is a **database** when it contains a \`database.json\`. Each note in that folder is a **row**; its column values live in the note's metadata (\`meta.properties\` in a JSON note, a \`properties\` map in Markdown frontmatter), keyed by **stable property id**:

\`\`\`json
// Projects/database.json
{
  "version": 1,
  "properties": [
    { "id": "p_status", "name": "Status", "type": "select", "options": ["Todo", "Done"] },
    { "id": "p_due", "name": "Due", "type": "date" }
  ],
  "views": [{ "name": "Table", "type": "table" }, { "name": "Board", "type": "board", "groupBy": "p_status" }]
}
\`\`\`

${chapter.databaseRow}

- Property \`type\` is one of: \`text\`, \`number\`, \`select\`, \`multiSelect\` (array of strings), \`date\` (ISO string), \`checkbox\` (boolean), \`url\`.
- **Add a row** by creating an ordinary note in the folder and setting its properties by property **id** (not name) — it appears in the table automatically. **Don't rename a property's \`id\`**; the \`name\` is just its label.
- A value for a property not in the schema is ignored, not an error.

## Creating and updating notes

1. **Create**: ${chapter.create}
2. **Update**: ${chapter.update}
3. **Write atomically** — write to a temp file in the same folder, then rename over the target — so the app never reads a half-written note.
4. **Don't clobber concurrent edits**: if a note may be open in the app, check that its bytes haven't changed since you read it before overwriting.
5. **Deleting**: prefer moving the file to \`.brain/trash/\` over hard deletion (the app treats deletes as recoverable).

## Finding things

- ${chapter.scanning}
- The app keeps a derived index for keyword + semantic search; when its CLI / MCP server are available, prefer those for ranked retrieval. Never treat the index in \`.brain/\` as the source of truth — the files are.

## Longevity

${chapter.longevity} Keep content in the files, not in app-only state.
`;
}

function bodyHash(body: string): string {
  return createHash('sha256').update(body.trim()).digest('hex').slice(0, 12);
}

/** The full guide file contents for a vault of `format`: a version/hash marker line, then the body. */
export function renderAgentGuide(format: NoteFormatId = DEFAULT_NOTE_FORMAT): string {
  const body = guideBody(format);
  return `<!-- second-brain:agent-guide v${AGENT_GUIDE_VERSION} managed:${bodyHash(body)} -->\n\n${body}`;
}

/**
 * The guide body without the marker — used to package the guide as an installable agent skill.
 * The skill is global (not tied to one vault), so it documents both formats' contracts.
 */
export function agentGuideBody(format: NoteFormatId = DEFAULT_NOTE_FORMAT): string {
  return guideBody(format);
}

/**
 * Ensure the vault's `AGENTS.md` is present and current, **without ever clobbering owner edits**:
 * absent → write it; ours-but-older-and-unmodified → refresh; owner-authored or owner-edited → leave
 * it alone. "Unmodified" means the body still hashes to the value in our marker line.
 */
export async function syncAgentGuide(vault: Vault): Promise<void> {
  const path = join(vault.root, AGENT_GUIDE_FILE);
  const expected = renderAgentGuide(vault.defaultFormat);
  let existing: string | null = null;
  try {
    existing = await readFile(path, 'utf8');
  } catch {
    existing = null;
  }
  if (existing === null) {
    await atomicWriteFile(path, expected);
    return;
  }
  const marker = existing.match(MARKER);
  if (!marker) return; // an owner's own AGENTS.md, not ours — never touch it
  const storedHash = marker[2];
  const fileBody = existing.replace(MARKER, '').trim();
  const unmodified = bodyHash(fileBody) === storedHash;
  // Refresh whenever the file is still ours *and* stale — a newer guide version **or** a vault whose
  // format changed (the guide describes the format, so conversion must update it).
  if (unmodified && existing.trim() !== expected.trim()) {
    await atomicWriteFile(path, expected);
  }
}
