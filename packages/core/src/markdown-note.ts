/**
 * The Markdown note format: a `.md` file = YAML frontmatter (the note envelope's metadata) + a
 * Markdown body (the document). Spec in docs/architecture/data-model.md § "Markdown format";
 * why it exists in ADR 0013.
 *
 * Everything here is a *boundary* conversion: the body goes through BlockNote's lossy converter
 * (ADR 0003) on both read and write, which is the trade a Markdown vault accepts in exchange for
 * plain-text files. Metadata is not lossy — unknown frontmatter keys survive verbatim, exactly as
 * unknown `meta` keys do in the JSON format.
 */
import { CURRENT_ENVELOPE_VERSION, type NoteEnvelope, type NoteMeta } from './envelope.js';
import { NoteParseError } from './errors.js';
import {
  FrontmatterError,
  frontmatterSource,
  joinFrontmatter,
  splitFrontmatter,
} from './frontmatter.js';
import { blocksToMarkdown, markdownToBlocks } from './markdown.js';

/** The frontmatter key holding the envelope schema version (the rest of the header is `meta`). */
const VERSION_KEY = 'version';

/**
 * Normalise a frontmatter `tags` value into the envelope's `string[]`. Other tools write tags as a
 * YAML list (Obsidian's default) but also as a comma- or space-separated scalar, so both are read.
 * Anything else is dropped rather than throwing — a weird tags value must not make a note unopenable.
 */
function normaliseTags(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) {
    return value.filter((t): t is string => typeof t === 'string' && t.trim() !== '');
  }
  if (typeof value === 'string') {
    return value
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return undefined;
}

/**
 * Split a `.md` note into its envelope metadata and its raw Markdown body — everything
 * {@link parseMarkdownNote} does *except* building the block document. Cheap: YAML only, no editor.
 */
export function parseMarkdownHead(text: string): { version: number; meta: NoteMeta; body: string } {
  const { data, body } = splitFrontmatter(text);

  const { [VERSION_KEY]: rawVersion, ...rest } = data;
  if (
    rawVersion !== undefined &&
    (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion))
  ) {
    throw new NoteParseError(`note ${VERSION_KEY} must be an integer`);
  }
  const version = rawVersion ?? CURRENT_ENVELOPE_VERSION;
  if (version > CURRENT_ENVELOPE_VERSION) {
    throw new NoteParseError(
      `note envelope version ${version} is newer than supported (${CURRENT_ENVELOPE_VERSION})`,
    );
  }

  // Key order is preserved so an untouched header re-serialises in the order the owner wrote it.
  const meta = rest as NoteMeta;
  const tags = normaliseTags(rest.tags);
  if (tags) meta.tags = tags;

  return { version, meta, body };
}

/** Block types whose text is literal and must keep its newlines. */
const VERBATIM_BLOCK_TYPES = new Set(['codeBlock']);

/** A line that opens a new Markdown construct, so the previous line must not absorb it. */
const STARTS_CONSTRUCT =
  /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~|\||<|\[\^|:{3}|(\*\s*){3,}$|(-\s*){3,}$|(_\s*){3,}$|(=)+\s*$)/;
/** Lines that must not be joined *into*, because doing so would change what they are. */
const CLOSED_LINE = /^\s*(#{1,6}\s|```|~~~|\||>)/;
/** An explicit CommonMark hard break the author asked for: two trailing spaces, or a backslash. */
const EXPLICIT_BREAK = /( {2}|\\)$/;

/**
 * Reflow hard-wrapped Markdown so a wrapped sentence becomes one line again.
 *
 * Most Markdown in the wild — and most agent output — wraps prose at 80–100 columns. BlockNote's
 * parser treats those wraps structurally: inside a paragraph the newline survives into the text node
 * (rendering as a visible mid-sentence break), and inside a list item the continuation becomes a
 * *nested child block* (rendering as an indented orphan). Neither is what the author wrote, and
 * neither is what CommonMark says a single newline means: a space.
 *
 * Deliberately line-based rather than a full parser. It only ever joins a line onto a **non-blank**
 * previous line that isn't a heading/table/quote/fence and didn't ask for a hard break, and it never
 * touches fenced code — so blank-line-separated paragraphs, lists, tables, and code survive intact.
 */
export function unwrapHardBreaks(markdown: string): string {
  const out: string[] = [];
  let inFence = false;

  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    const previous = out[out.length - 1];
    const canJoin =
      previous !== undefined &&
      previous.trim() !== '' &&
      !CLOSED_LINE.test(previous) &&
      !EXPLICIT_BREAK.test(previous) &&
      line.trim() !== '' &&
      !STARTS_CONSTRUCT.test(line);

    if (canJoin) out[out.length - 1] = `${previous.replace(/\s+$/, '')} ${line.trim()}`;
    else out.push(line);
  }

  return out.join('\n');
}

/**
 * Join *soft* line breaks inside a block's inline text: a single newline within a Markdown paragraph
 * means a space (CommonMark), but BlockNote's parser leaves the raw `\n` in the text node, and the
 * editor renders it as a visible break. Most Markdown in the wild — and most agent output — is
 * hard-wrapped at 80–100 columns, so without this every wrapped sentence displays broken mid-line.
 *
 * Code blocks are left alone: their newlines are content.
 */
function joinSoftBreaks(blocks: unknown[]): unknown[] {
  const fixInline = (content: unknown): unknown => {
    if (!Array.isArray(content)) return content;
    return content.map((node) => {
      if (!node || typeof node !== 'object') return node;
      const n = node as { type?: string; text?: unknown; content?: unknown };
      if (typeof n.text === 'string' && n.text.includes('\n')) {
        return { ...n, text: n.text.replace(/[ \t]*\n[ \t]*/g, ' ') };
      }
      if (n.content !== undefined) return { ...n, content: fixInline(n.content) };
      return node;
    });
  };
  const walk = (list: unknown[]): unknown[] =>
    list.map((block) => {
      if (!block || typeof block !== 'object') return block;
      const b = block as { type?: string; content?: unknown; children?: unknown };
      if (typeof b.type === 'string' && VERBATIM_BLOCK_TYPES.has(b.type)) return block;
      const next: Record<string, unknown> = { ...b };
      if (b.content !== undefined) next.content = fixInline(b.content);
      if (Array.isArray(b.children)) next.children = walk(b.children);
      return next;
    });
  return walk(blocks);
}

/**
 * Parse a `.md` note file into an envelope. A file with no frontmatter is valid — that is what lets
 * an arbitrary Markdown folder be read as a vault; `title` then falls back to the filename (applied
 * by the path helpers) and timestamps are seeded on the first write.
 */
export async function parseMarkdownNote(text: string): Promise<NoteEnvelope> {
  const { version, meta, body } = parseMarkdownHead(text);
  // Reflow first (structural: list continuations), then mop up any newline the parser still leaves
  // inside a paragraph's text.
  const blocks = await markdownToBlocks(unwrapHardBreaks(body));
  return { version, meta, blocks: joinSoftBreaks(blocks) };
}

/**
 * Strip Markdown syntax to readable plain text, for the search index and link scan. Deliberately a
 * few regexes rather than a real parser: this feeds full-text search and snippets, where "close
 * enough" is the right trade for being ~50× cheaper than a block conversion.
 *
 * `[[wikilinks]]` are left **exactly** as written — link extraction runs on this text (ADR 0010), and
 * the inline-link rule only matches `[text](url)`, which a wikilink never is.
 */
export function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/^```[^\n]*$/gm, '') // fence lines (the code inside stays — it's content)
    .replace(/^\s{0,3}>\s?/gm, '') // blockquote markers
    .replace(/^\s{0,3}#{1,6}\s+/gm, '') // ATX heading markers
    .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, '') // list bullets + task boxes
    .replace(/^\s{0,3}([-*_])\s*(\1\s*){2,}$/gm, '') // thematic breaks
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images → alt text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // inline links → link text
    .replace(/(\*\*|__)(.*?)\1/g, '$2') // bold
    .replace(/(^|[^*_\w])([*_])(?!\s)([^*_]+?)\2(?![*_\w])/g, '$1$3') // italic
    .replace(/`([^`]+)`/g, '$1') // inline code
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The cheap read derived views use: metadata + plain text, without building the block document.
 * Indexing and the vault-wide link scan read every note in the vault, so paying for a full Markdown→
 * blocks conversion there is what made a large Markdown vault stall the app (see LEARNINGS).
 */
export function readMarkdownNoteText(text: string): { meta: NoteMeta; text: string } {
  try {
    const { meta, body } = parseMarkdownHead(text);
    return { meta, text: markdownToPlainText(body) };
  } catch (error) {
    // Search and links can use just the body. Never index broken YAML as note text.
    if (!(error instanceof FrontmatterError)) throw error;
    const source = frontmatterSource(text);
    if (!source) throw error;
    return { meta: {}, text: markdownToPlainText(source.body) };
  }
}

/**
 * Serialise an envelope to a `.md` file: `version` first, then the metadata keys in their existing
 * order, then the rendered body. Unlike the JSON format this is **not** byte-stable for a document
 * that came from Markdown — the body is normalised to the converter's output (data-model § Markdown
 * format), which is why the capability matrix exists.
 */
export async function serializeMarkdownNote(note: NoteEnvelope): Promise<string> {
  const data: Record<string, unknown> = { [VERSION_KEY]: note.version };
  for (const [key, value] of Object.entries(note.meta)) {
    // An empty tag list is noise in a header; every other key is written as-is.
    if (key === 'tags' && Array.isArray(value) && value.length === 0) continue;
    if (value !== undefined) data[key] = value;
  }
  return joinFrontmatter(data, await blocksToMarkdown(note.blocks));
}
