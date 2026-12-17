/**
 * YAML frontmatter: split a Markdown file into its `---` header and body, and join them back.
 * Pure — no I/O, no clock. Used by the Markdown note format (ADR 0013); the format spec lives in
 * docs/architecture/data-model.md § "Markdown format".
 *
 * Parsing is deliberately conservative: a malformed header **throws** rather than being swallowed as
 * body text, because silently reinterpreting a header as prose would rewrite it away on the next
 * save (AGENTS.md → no silent data loss). A file with no header at all is fine and common — that is
 * what makes an arbitrary Markdown folder readable.
 */
import { parse as parseYaml, stringify as stringifyYaml, YAMLParseError } from 'yaml';
import { NoteParseError } from './errors.js';

/** A Markdown file split into its frontmatter mapping and the body after it. */
export interface FrontmatterDoc {
  /** The header's key/values; `{}` when the file has no frontmatter. */
  data: Record<string, unknown>;
  /** Everything after the header (leading blank lines trimmed), or the whole file when there is none. */
  body: string;
}

/** The fence that opens and closes a frontmatter block. */
const FENCE = '---';

/**
 * A file opening with `---` on its own first line, up to the next `---` line. Anchored at the very
 * start so a horizontal rule further down a document is never mistaken for a header. The header stops at
 * the first closing fence so an empty header (`---\n---`) matches. `\r?` keeps CRLF files working.
 */
const FRONTMATTER_RE = /^(\uFEFF?---\r?\n)((?:[^\n]*\n)*?)(---[ \t]*(?:\r?\n|$))/;

/** The exact boundaries also let a repair replace just the YAML, without reflowing Markdown. */
export function frontmatterSource(text: string) {
  const match = FRONTMATTER_RE.exec(text);
  if (!match) return null;
  const [matched, opening = '', header = '', closing = ''] = match;
  return { opening, header, closing, body: text.slice(matched.length) };
}

export class FrontmatterError extends NoteParseError {
  constructor(
    message: string,
    readonly hint: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function syntaxHint(cause: unknown, header: string): string {
  const line = cause instanceof YAMLParseError ? cause.linePos?.[0]?.line : undefined;
  const lines = header.split('\n').length - 1;
  const where = line ? `Check line ${Math.min(line, lines)} of the header. ` : '';
  if (cause instanceof YAMLParseError) {
    switch (cause.code) {
      case 'DUPLICATE_KEY':
        return `${where}Use each field name only once.`;
      case 'BLOCK_AS_IMPLICIT_KEY':
        return `${where}If the value includes a colon, put the whole value in quotes.`;
      case 'MISSING_CHAR':
        return `${where}Look for a missing closing quote or bracket.`;
    }
  }
  return `${where}Look for uneven indentation, missing quotes or unmatched brackets.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Split `text` into frontmatter data and body. Text without a leading `---` fence (or with an
 * unterminated one) is treated as all body — no header, no error.
 */
export function splitFrontmatter(text: string): FrontmatterDoc {
  const source = frontmatterSource(text);
  if (!source) return { data: {}, body: text };

  const yamlSource = source.header;
  const body = source.body.replace(/^\r?\n+/, '');

  // An empty header (`---\n---`) is legal and means "no keys".
  if (!yamlSource.trim()) return { data: {}, body };

  let parsed: unknown;
  try {
    parsed = parseYaml(yamlSource);
  } catch (cause) {
    throw new FrontmatterError(
      'note frontmatter is not valid YAML',
      syntaxHint(cause, yamlSource),
      { cause },
    );
  }
  if (parsed === null || parsed === undefined) return { data: {}, body };
  if (!isRecord(parsed)) {
    throw new FrontmatterError(
      'note frontmatter must be a mapping of keys to values',
      'Give each field a name and a value, for example “title: Trip notes”.',
    );
  }
  return { data: parsed, body };
}

/**
 * Join frontmatter and body into a file. An empty `data` produces no header at all, so a note with
 * nothing to record stays a plain Markdown file. Output always ends with exactly one newline.
 */
export function joinFrontmatter(data: Record<string, unknown>, body: string): string {
  const content = body.replace(/\s+$/, '');
  const tail = content ? `${content}\n` : '';
  if (Object.keys(data).length === 0) return tail;
  // lineWidth: 0 disables folding — wrapped long values would churn diffs and can change meaning.
  const header = stringifyYaml(data, { lineWidth: 0 });
  return `${FENCE}\n${header}${FENCE}\n${tail ? `\n${tail}` : ''}`;
}
