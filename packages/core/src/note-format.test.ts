import { describe, expect, it } from 'vitest';
import { blocksToText } from './blocks-text.js';
import { CURRENT_ENVELOPE_VERSION, type NoteEnvelope } from './envelope.js';
import { InvalidPathError, NoteParseError } from './errors.js';
import {
  markdownToPlainText,
  parseMarkdownNote,
  readMarkdownNoteText,
  serializeMarkdownNote,
  unwrapHardBreaks,
} from './markdown-note.js';
import { noteFormat, noteFormatForPath } from './note-format.js';
import {
  isNoteFile,
  noteDisplayName,
  noteExtensionOf,
  noteFormatOf,
  notePathInFormat,
} from './paths.js';

function paragraph(text: string): unknown {
  return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }] };
}

describe('format resolution (paths)', () => {
  it('resolves each format from its extension', () => {
    expect(noteFormatOf('a/b.note.json')).toBe('json');
    expect(noteFormatOf('a/b.md')).toBe('markdown');
    expect(noteFormatOf('a/b.txt')).toBeNull();
    expect(noteFormatOf('.md')).toBeNull(); // extension alone is not a filename
  });

  it('recognises note files and excludes reserved root files', () => {
    expect(isNoteFile('Notes/Plain.md')).toBe(true);
    expect(isNoteFile('Notes/Plain.note.json')).toBe(true);
    expect(isNoteFile('RULES.md')).toBe(false);
    expect(isNoteFile('AGENTS.md')).toBe(false);
    // Reserved only at the root — a note may legitimately be called RULES.md in a subfolder.
    expect(isNoteFile('Guide/RULES.md')).toBe(true);
  });

  it('strips whichever extension a note carries for its display name', () => {
    expect(noteDisplayName('Journal/Monday.note.json')).toBe('Monday');
    expect(noteDisplayName('Journal/Monday.md')).toBe('Monday');
    expect(noteDisplayName('Journal/Monday')).toBe('Monday');
  });

  it('swaps extensions for conversion', () => {
    expect(notePathInFormat('a/b.md', 'json')).toBe('a/b.note.json');
    expect(notePathInFormat('a/b.note.json', 'markdown')).toBe('a/b.md');
    expect(notePathInFormat('a/b.md', 'markdown')).toBe('a/b.md');
  });

  it('prefers the longest matching extension', () => {
    expect(noteExtensionOf('notes.note.json')).toBe('.note.json');
  });
});

describe('noteFormatForPath', () => {
  it('returns the adapter for a note path', () => {
    expect(noteFormatForPath('a.note.json').id).toBe('json');
    expect(noteFormatForPath('a.md').id).toBe('markdown');
  });

  it('rejects non-note and reserved paths', () => {
    expect(() => noteFormatForPath('a.txt')).toThrow(InvalidPathError);
    expect(() => noteFormatForPath('RULES.md')).toThrow(InvalidPathError);
    expect(() => noteFormatForPath('AGENTS.md')).toThrow(InvalidPathError);
  });
});

describe('markdown note format', () => {
  it('parses the full envelope out of frontmatter', async () => {
    const note = await parseMarkdownNote(
      '---\nversion: 1\ntitle: Tuesday\ntags:\n  - journal\ncreated: 2026-07-08T00:00:00Z\nupdated: 2026-07-08T01:00:00Z\n---\n\nHello world.\n',
    );
    expect(note.version).toBe(1);
    expect(note.meta.title).toBe('Tuesday');
    expect(note.meta.tags).toEqual(['journal']);
    expect(note.meta.created).toBe('2026-07-08T00:00:00Z');
    expect(JSON.stringify(note.blocks)).toContain('Hello world.');
  });

  it('parses a file with no frontmatter (an arbitrary Markdown folder note)', async () => {
    const note = await parseMarkdownNote('# Plain\n\nBody text.\n');
    expect(note.version).toBe(CURRENT_ENVELOPE_VERSION);
    expect(note.meta.title).toBeUndefined();
    expect(note.meta.tags).toBeUndefined();
    expect(JSON.stringify(note.blocks)).toContain('Body text.');
  });

  it('preserves unknown frontmatter keys through a round-trip', async () => {
    const source = '---\ntitle: Foreign\naliases:\n  - Old Name\ncssclass: wide\n---\n\nBody.\n';
    const note = await parseMarkdownNote(source);
    expect(note.meta.aliases).toEqual(['Old Name']);
    const text = await serializeMarkdownNote(note);
    expect(text).toContain('aliases:');
    expect(text).toContain('Old Name');
    expect(text).toContain('cssclass: wide');
  });

  it('accepts tags written as a scalar as well as a list', async () => {
    expect((await parseMarkdownNote('---\ntags: alpha, beta\n---\n\nx\n')).meta.tags).toEqual([
      'alpha',
      'beta',
    ]);
    expect((await parseMarkdownNote('---\ntags:\n  - alpha\n---\n\nx\n')).meta.tags).toEqual([
      'alpha',
    ]);
  });

  it('ignores a nonsense tags value rather than failing to open the note', async () => {
    const note = await parseMarkdownNote('---\ntags: 42\n---\n\nx\n');
    expect(note.meta.tags).toBe(42); // preserved verbatim, not normalised into a list
    expect(JSON.stringify(note.blocks)).toContain('x');
  });

  it('refuses an envelope version newer than supported', async () => {
    await expect(parseMarkdownNote('---\nversion: 99\n---\n\nx\n')).rejects.toBeInstanceOf(
      NoteParseError,
    );
  });

  it('refuses a non-integer version', async () => {
    await expect(parseMarkdownNote('---\nversion: hello\n---\n\nx\n')).rejects.toBeInstanceOf(
      NoteParseError,
    );
  });

  it('serialises version first, then metadata, then the body', async () => {
    const note: NoteEnvelope = {
      version: 1,
      meta: { title: 'T', tags: ['a'], created: 'X', updated: 'Y' },
      blocks: [paragraph('Body.')],
    };
    const text = await serializeMarkdownNote(note);
    expect(text.startsWith('---\nversion: 1\ntitle: T\n')).toBe(true);
    expect(text).toContain('Body.');
  });

  it('omits an empty tag list from the header', async () => {
    const text = await serializeMarkdownNote({
      version: 1,
      meta: { title: 'T', tags: [] },
      blocks: [paragraph('x')],
    });
    expect(text).not.toContain('tags');
  });

  it('is stable across a second serialise (no drift once normalised)', async () => {
    const first = await serializeMarkdownNote({
      version: 1,
      meta: { title: 'T', created: 'X', updated: 'Y' },
      blocks: [paragraph('Body text.')],
    });
    const second = await serializeMarkdownNote(await parseMarkdownNote(first));
    expect(second).toBe(first);
  });
});

describe('json note format (unchanged by the registry)', () => {
  it('round-trips byte-identically', async () => {
    const json = noteFormat('json');
    const source = `{\n  "version": 1,\n  "meta": {\n    "title": "T"\n  },\n  "blocks": []\n}\n`;
    expect(await json.serialize(await json.parse(source))).toBe(source);
  });
});

/**
 * The cheap derived-view read (`readText`). Indexing and the link scan touch every note in the vault,
 * so they must not build block documents — that is what stalled a large Markdown vault (see
 * LEARNINGS). These tests pin both the cheapness (no editor involved) and the text quality.
 */
describe('hard-wrapped Markdown (what people and agents actually write)', () => {
  const wrapped = [
    'The order of work is: what must be owned → what the roadmap demands → what capacity',
    'that needs →',
    'what shape delivers it. It stays empty until the roadmap exists. That constraint is',
    'enforced by the subagent.',
  ].join('\n');

  it('joins soft line breaks into one flowing paragraph', async () => {
    const note = await parseMarkdownNote(`---\ntitle: T\n---\n\n${wrapped}\n`);
    expect(note.blocks).toHaveLength(1);
    expect(blocksToText(note.blocks)).toBe(
      'The order of work is: what must be owned → what the roadmap demands → what capacity that needs → what shape delivers it. It stays empty until the roadmap exists. That constraint is enforced by the subagent.',
    );
    // No stray newlines left inside the paragraph — those render as visible mid-sentence breaks.
    expect(JSON.stringify(note.blocks)).not.toContain('\\n');
  });

  it('keeps newlines inside code blocks, where they are content', async () => {
    const note = await parseMarkdownNote('```mermaid\ngraph TD;\n  A-->B;\n```\n');
    expect(blocksToText(note.blocks)).toBe('graph TD;\n  A-->B;');
  });

  it('joins soft breaks inside list items too', async () => {
    const note = await parseMarkdownNote(
      "- Byte's vision requires every restaurant to deliver on every promise. You cannot know\n  whether a promise was delivered without measuring it.\n",
    );
    expect(blocksToText(note.blocks)).toBe(
      "Byte's vision requires every restaurant to deliver on every promise. You cannot know whether a promise was delivered without measuring it.",
    );
  });

  it('round-trips to unwrapped Markdown, then stays stable', async () => {
    const once = await serializeMarkdownNote(await parseMarkdownNote(`${wrapped}\n`));
    expect(once).not.toContain('capacity\nthat needs');
    expect(await serializeMarkdownNote(await parseMarkdownNote(once))).toBe(once);
  });
});

describe('unwrapHardBreaks (reflow safety)', () => {
  it('keeps blank-line-separated paragraphs separate', () => {
    expect(unwrapHardBreaks('One line\nwrapped.\n\nSecond para.')).toBe(
      'One line wrapped.\n\nSecond para.',
    );
  });

  it('never absorbs a heading, list item, quote, or table row', () => {
    expect(unwrapHardBreaks('Prose here\n## Heading')).toBe('Prose here\n## Heading');
    expect(unwrapHardBreaks('Prose here\n- item')).toBe('Prose here\n- item');
    expect(unwrapHardBreaks('Prose here\n> quote')).toBe('Prose here\n> quote');
    expect(unwrapHardBreaks('Prose here\n| a | b |')).toBe('Prose here\n| a | b |');
    expect(unwrapHardBreaks('Prose here\n1. first')).toBe('Prose here\n1. first');
    expect(unwrapHardBreaks('Prose here\n---')).toBe('Prose here\n---');
  });

  it('never joins onto a heading, quote, or table row', () => {
    expect(unwrapHardBreaks('## Heading\nprose')).toBe('## Heading\nprose');
    expect(unwrapHardBreaks('| a | b |\n| - | - |')).toBe('| a | b |\n| - | - |');
  });

  it('leaves fenced code untouched, including blank lines inside it', () => {
    const fenced = '```js\nconst a = 1;\n\nconst b = 2;\n```\nprose after';
    expect(unwrapHardBreaks(fenced)).toBe(fenced);
  });

  it('honours an explicit hard break (two trailing spaces or a backslash)', () => {
    expect(unwrapHardBreaks('Line one  \nline two')).toBe('Line one  \nline two');
    expect(unwrapHardBreaks('Line one\\\nline two')).toBe('Line one\\\nline two');
  });

  it('joins a wrapped list-item continuation into the item', () => {
    expect(unwrapHardBreaks('- an item that is\n  wrapped over lines\n- next item')).toBe(
      '- an item that is wrapped over lines\n- next item',
    );
  });

  it('keeps a nested list item nested', () => {
    expect(unwrapHardBreaks('- parent\n  - child')).toBe('- parent\n  - child');
  });

  it('is idempotent', () => {
    const once = unwrapHardBreaks('Wrapped\nprose here.\n\n- item\n  continued');
    expect(unwrapHardBreaks(once)).toBe(once);
  });
});

describe('markdownToPlainText', () => {
  it('strips heading, emphasis, list, and quote syntax', () => {
    expect(markdownToPlainText('# Title\n\nSome **bold** and *italic* text.')).toBe(
      'Title\n\nSome bold and italic text.',
    );
    expect(markdownToPlainText('- one\n- two\n')).toBe('one\ntwo');
    expect(markdownToPlainText('1. first\n2. second')).toBe('first\nsecond');
    expect(markdownToPlainText('> quoted')).toBe('quoted');
    expect(markdownToPlainText('- [ ] todo\n- [x] done')).toBe('todo\ndone');
  });

  it('keeps link and image text but drops the URL', () => {
    expect(markdownToPlainText('See [the docs](https://example.com/x).')).toBe('See the docs.');
    expect(markdownToPlainText('![a diagram](./d.png)')).toBe('a diagram');
  });

  it('leaves wikilinks exactly as written (link extraction runs on this text)', () => {
    const text = 'See [[People/Rob|Rob]] and [[Alpha]].';
    expect(markdownToPlainText(text)).toBe(text);
  });

  it('keeps code content but drops the fences', () => {
    expect(markdownToPlainText('```mermaid\ngraph TD; A-->B;\n```')).toBe('graph TD; A-->B;');
    expect(markdownToPlainText('Use `npm ci` here.')).toBe('Use npm ci here.');
  });

  it('leaves underscores inside words alone', () => {
    expect(markdownToPlainText('call some_function_name now')).toBe('call some_function_name now');
  });
});

describe('readText (cheap derived-view read)', () => {
  it('returns metadata and plain text for a Markdown note', async () => {
    const { meta, text } = readMarkdownNoteText(
      '---\ntitle: T\ntags:\n  - a\n---\n\n# Heading\n\nBody **text**.\n',
    );
    expect(meta.title).toBe('T');
    expect(meta.tags).toEqual(['a']);
    expect(text).toBe('Heading\n\nBody text.');
  });

  it('works on a note with no frontmatter', async () => {
    const { meta, text } = readMarkdownNoteText('# Plain\n\nJust text.\n');
    expect(meta.title).toBeUndefined();
    expect(text).toBe('Plain\n\nJust text.');
  });

  it('keeps a damaged note searchable without indexing its header or allowing a lossy save', async () => {
    const raw = '---\ntitle: Broken: header\nsecret: omitted\n---\n\n# Trail guide\n\n[[Maps]]';
    expect(await noteFormat('markdown').readText(raw)).toEqual({
      meta: {},
      text: 'Trail guide\n\n[[Maps]]',
    });
    await expect(noteFormat('markdown').parse(raw)).rejects.toThrow(NoteParseError);
    expect(() => readMarkdownNoteText('---\nversion: 99\n---\nBody')).toThrow(NoteParseError);
  });

  it('agrees with the full parse on the note\u2019s text content', async () => {
    const source = '---\ntitle: T\n---\n\n# Heading\n\n- one\n- two\n';
    const viaBlocks = blocksToText((await parseMarkdownNote(source)).blocks);
    expect(readMarkdownNoteText(source).text).toBe(viaBlocks);
  });

  it('is available for both formats through the registry', async () => {
    const json = `{"version":1,"meta":{"title":"J"},"blocks":[{"type":"paragraph","content":[{"type":"text","text":"Hi","styles":{}}]}]}`;
    expect(await noteFormat('json').readText(json)).toEqual({ meta: { title: 'J' }, text: 'Hi' });
    expect((await noteFormat('markdown').readText('---\ntitle: M\n---\n\nHi\n')).text).toBe('Hi');
  });
});
