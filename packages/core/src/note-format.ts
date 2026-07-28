/**
 * The note-format registry: extension → how to parse and serialise that format (ADR 0013).
 * A note's format is resolved from **its own path**, never from a vault-wide mode, so a vault may
 * hold both formats and conversion is a per-note operation. Adding a format is one entry here.
 *
 * The interface is async because Markdown conversion needs the headless editor (ADR 0003); the JSON
 * adapter is the existing pure envelope codec wrapped to match.
 */
import { blocksToText } from './blocks-text.js';
import { type NoteEnvelope, type NoteMeta, parseNote, serializeNote } from './envelope.js';
import { InvalidPathError } from './errors.js';
import {
  isReservedRootFile,
  NOTE_FORMAT_EXTENSIONS,
  type NoteFormatId,
  noteFormatOf,
} from './paths.js';

/** Metadata plus plain text, with no block document built — what derived views need. */
export interface NoteText {
  meta: NoteMeta;
  text: string;
}

/** How one on-disk note format is read and written. */
export interface NoteFormat {
  id: NoteFormatId;
  /** The file extension that selects this format. */
  extension: string;
  /** Text of a note file → envelope. Throws {@link NoteParseError} on malformed input. */
  parse(text: string): Promise<NoteEnvelope>;
  /** Envelope → the text to write to a note file of this format. */
  serialize(note: NoteEnvelope): Promise<string>;
  /**
   * The **cheap** read for derived views (search index, vault-wide link scan): metadata + plain text,
   * skipping the block document entirely. These paths read *every* note in the vault, so for Markdown
   * this is the difference between a few YAML+regex passes and a full editor conversion per note.
   */
  readText(text: string): Promise<NoteText>;
}

const FORMATS: Record<NoteFormatId, NoteFormat> = {
  json: {
    id: 'json',
    extension: NOTE_FORMAT_EXTENSIONS.json,
    parse: async (text) => parseNote(text),
    serialize: async (note) => serializeNote(note),
    readText: async (text) => {
      // JSON already holds the document; pulling text out of the blocks is the cheap path here.
      const note = parseNote(text);
      return { meta: note.meta, text: blocksToText(note.blocks) };
    },
  },
  markdown: {
    id: 'markdown',
    extension: NOTE_FORMAT_EXTENSIONS.markdown,
    // Lazy-imported so a JSON-only vault never loads the headless editor (and its jsdom) — same
    // reasoning as the lazy converters in import-file.ts.
    parse: async (text) => (await import('./markdown-note.js')).parseMarkdownNote(text),
    serialize: async (note) => (await import('./markdown-note.js')).serializeMarkdownNote(note),
    readText: async (text) => (await import('./markdown-note.js')).readMarkdownNoteText(text),
  },
};

/** The format with the given id. */
export function noteFormat(id: NoteFormatId): NoteFormat {
  return FORMATS[id];
}

/**
 * The format a note path is stored in. Throws {@link InvalidPathError} for anything that isn't a
 * note file — an unknown extension or a reserved root file (`RULES.md`, `AGENTS.md`) — so a stray
 * write can never reinterpret vault infrastructure as a note.
 */
export function noteFormatForPath(relPath: string): NoteFormat {
  if (isReservedRootFile(relPath)) {
    throw new InvalidPathError(`path is a reserved vault file, not a note: ${relPath}`);
  }
  const id = noteFormatOf(relPath);
  if (!id) {
    throw new InvalidPathError(
      `note path must end with one of ${Object.values(NOTE_FORMAT_EXTENSIONS).join(', ')}: ${relPath}`,
    );
  }
  return FORMATS[id];
}
