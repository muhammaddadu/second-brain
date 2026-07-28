import { describe, expect, it } from 'vitest';
import { type NoteEnvelope, parseNote, serializeNote } from './envelope.js';
import { parseMarkdownNote, serializeMarkdownNote } from './markdown-note.js';
import { blocksToText } from './search.js';

/**
 * Storage is lossless by construction (ADR 0001): blocks are persisted verbatim. This proves the
 * persistence layer's half of the E2 fidelity criterion — a note carrying every common block
 * type survives save → reload → save byte-identically, and blocks untouched by an edit are
 * byte-identical after a re-save. (The editor's half — that BlockNote reproduces these blocks — is
 * exercised by the desktop E2E.)
 */
const DIVERSE_NOTE: NoteEnvelope = {
  version: 1,
  meta: { title: 'Every block', tags: ['fidelity'], created: 'c', updated: 'u' },
  blocks: [
    {
      id: '1',
      type: 'heading',
      props: { level: 1 },
      content: [{ type: 'text', text: 'H1', styles: {} }],
      children: [],
    },
    {
      id: '2',
      type: 'paragraph',
      props: {},
      content: [
        { type: 'text', text: 'bold', styles: { bold: true } },
        { type: 'text', text: ' and ', styles: {} },
        { type: 'text', text: 'italic', styles: { italic: true } },
      ],
      children: [],
    },
    {
      id: '3',
      type: 'bulletListItem',
      props: {},
      content: [{ type: 'text', text: 'one', styles: {} }],
      children: [],
    },
    {
      id: '4',
      type: 'numberedListItem',
      props: {},
      content: [{ type: 'text', text: 'first', styles: {} }],
      children: [],
    },
    {
      id: '5',
      type: 'checkListItem',
      props: { checked: true },
      content: [{ type: 'text', text: 'done', styles: {} }],
      children: [],
    },
    {
      id: '6',
      type: 'quote',
      props: {},
      content: [{ type: 'text', text: 'quoted', styles: {} }],
      children: [],
    },
    {
      id: '7',
      type: 'codeBlock',
      props: { language: 'mermaid' },
      content: [{ type: 'text', text: 'graph TD; A-->B;', styles: {} }],
      children: [],
    },
  ],
};

describe('block fidelity', () => {
  it('round-trips a note with every common block type byte-identically', () => {
    const once = serializeNote(DIVERSE_NOTE);
    const twice = serializeNote(parseNote(once));
    expect(twice).toBe(once);
  });

  it('keeps a diagram (mermaid) code block byte-identical across save/reload', () => {
    const serialized = serializeNote(DIVERSE_NOTE);
    const reparsed = parseNote(serialized);
    const codeBlock = reparsed.blocks.find(
      (b): b is { type: string; props: { language?: string } } =>
        typeof b === 'object' && b !== null && (b as { type?: string }).type === 'codeBlock',
    );
    expect(codeBlock?.props.language).toBe('mermaid');
    expect(serializeNote(reparsed)).toBe(serialized);
  });
});

/**
 * The Markdown format's half of the same criterion (E12 / ADR 0013). A Markdown vault trades exact
 * fidelity for plain-text files, so these tests pin the trade **in both directions** — what is
 * guaranteed to survive, and what is knowingly lost — so the capability matrix in
 * docs/architecture/data-model.md is proven rather than asserted in prose.
 */
async function markdownRoundTrip(note: NoteEnvelope): Promise<NoteEnvelope> {
  return parseMarkdownNote(await serializeMarkdownNote(note));
}

function blockTypes(note: NoteEnvelope): string[] {
  return note.blocks.map((b) => (b as { type?: string }).type ?? '?');
}

describe('markdown fidelity — what survives (capability matrix)', () => {
  it('preserves metadata exactly: title, tags, timestamps, unknown keys, properties', async () => {
    const note: NoteEnvelope = {
      version: 1,
      meta: {
        title: 'Every block',
        tags: ['fidelity', 'markdown'],
        created: '2026-07-07T09:30:00Z',
        updated: '2026-07-08T10:00:00Z',
        properties: { p1: 'Shipped', p2: 3 },
        aliases: ['Old Name'],
      },
      blocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', styles: {} }] }],
    };
    expect((await markdownRoundTrip(note)).meta).toEqual(note.meta);
  });

  it('preserves text content of every common block type', async () => {
    const text = blocksToText((await markdownRoundTrip(DIVERSE_NOTE)).blocks);
    for (const expected of ['H1', 'bold', 'italic', 'one', 'first', 'done', 'quoted']) {
      expect(text).toContain(expected);
    }
  });

  it('preserves block structure for Markdown-expressible types', async () => {
    const types = blockTypes(await markdownRoundTrip(DIVERSE_NOTE));
    for (const expected of [
      'heading',
      'paragraph',
      'bulletListItem',
      'numberedListItem',
      'checkListItem',
      'quote',
      'codeBlock',
    ]) {
      expect(types).toContain(expected);
    }
  });

  it('preserves inline styles Markdown can express', async () => {
    const round = await markdownRoundTrip(DIVERSE_NOTE);
    const styles = JSON.stringify(round.blocks);
    expect(styles).toContain('"bold":true');
    expect(styles).toContain('"italic":true');
  });

  it('preserves a mermaid diagram as a fenced code block with its language', async () => {
    const round = await markdownRoundTrip(DIVERSE_NOTE);
    const code = round.blocks.find((b) => (b as { type?: string }).type === 'codeBlock') as
      | { props?: { language?: string } }
      | undefined;
    expect(code?.props?.language).toBe('mermaid');
    expect(blocksToText(round.blocks)).toContain('graph TD; A-->B;');
  });

  it('preserves wikilinks verbatim (plain text, ADR 0010)', async () => {
    const note: NoteEnvelope = {
      version: 1,
      meta: {},
      blocks: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'See [[People/Rob|Rob]] and [[Alpha]].', styles: {} }],
        },
      ],
    };
    expect(blocksToText((await markdownRoundTrip(note)).blocks)).toBe(
      'See [[People/Rob|Rob]] and [[Alpha]].',
    );
  });

  it('is stable after the first normalisation — no ongoing drift', async () => {
    const once = await serializeMarkdownNote(DIVERSE_NOTE);
    const twice = await serializeMarkdownNote(await parseMarkdownNote(once));
    expect(twice).toBe(once);
  });
});

describe('markdown fidelity — what is knowingly lost', () => {
  it('drops block ids (they are regenerated on parse, so files are not byte-stable)', async () => {
    const round = await markdownRoundTrip(DIVERSE_NOTE);
    const originalIds = DIVERSE_NOTE.blocks.map((b) => (b as { id?: string }).id);
    const roundIds = round.blocks.map((b) => (b as { id?: string }).id);
    expect(originalIds).toContain('1');
    expect(roundIds).not.toEqual(originalIds);
  });

  it('flattens children of a non-list block instead of nesting them', async () => {
    const nested: NoteEnvelope = {
      version: 1,
      meta: {},
      blocks: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'parent', styles: {} }],
          children: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'child', styles: {} }],
              children: [],
            },
          ],
        },
      ],
    };
    const round = await markdownRoundTrip(nested);
    // The text survives — nothing is deleted — but the parent/child relationship does not.
    expect(blocksToText(round.blocks)).toContain('child');
    const parent = round.blocks[0] as { children?: unknown[] };
    expect(parent.children ?? []).toHaveLength(0);
  });

  it('drops styling Markdown cannot express (text colour)', async () => {
    const coloured: NoteEnvelope = {
      version: 1,
      meta: {},
      blocks: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'red', styles: { textColor: 'red' } }],
        },
      ],
    };
    const round = await markdownRoundTrip(coloured);
    // The text survives; the colour does not — it comes back with empty inline styles.
    expect(blocksToText(round.blocks)).toBe('red');
    const content = (round.blocks[0] as { content?: { styles?: Record<string, unknown> }[] })
      .content;
    expect(content?.[0]?.styles).toEqual({});
  });
});
