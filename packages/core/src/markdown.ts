/**
 * Markdown ↔ BlockNote-blocks conversion, headless. The vault's resting format is native block
 * JSON (ADR 0001); Markdown is only an interchange format at the boundary. Core owns this
 * conversion so every surface behaves identically — done here with BlockNote's own headless
 * `ServerBlockNoteEditor` (with an isolated DOM) so the CLI and MCP server can convert with the app
 * closed. Conversion is intentionally lossy by BlockNote's definition; that loss is confined to
 * this boundary and never touches the stored file. See ADR 0003.
 */
// Type-only: erased at runtime, so importing the type costs nothing.
import type { ServerBlockNoteEditor } from '@blocknote/server-util';

type Editor = ReturnType<typeof ServerBlockNoteEditor.create>;

interface MarkdownConverter {
  parse(text: string): Promise<unknown[]>;
  serialize(blocks: unknown[]): Promise<string>;
}

// Desktop injects a worker transport at boot. The worker, CLI and MCP use the same local codec.
let converter: MarkdownConverter | undefined;
export function setMarkdownConverter(value: MarkdownConverter): void {
  converter = value;
}

// One editor instance is enough and avoids re-creating the (heavy) engine per call.
let sharedEditor: Editor | undefined;

/**
 * Resolve the shared headless editor, importing BlockNote on first use.
 *
 * The import is **deliberately dynamic**. Loading `@blocknote/server-util` costs ~400 ms, and a static
 * import made every consumer of `packages/core`'s barrel pay it at startup — including headless paths
 * that never convert anything: `brain` for a plain read, `brain-mcp` starting up, and E13's
 * prompt-time recall hook, where it dominated the entire measured cost. Both exported functions were
 * already async, so deferring costs callers nothing.
 */
async function editor(): Promise<Editor> {
  if (!sharedEditor) {
    const { ServerBlockNoteEditor: Server } = await import('@blocknote/server-util');
    const { getDocument } = await import('@blocknote/server-util/dom');
    sharedEditor ??= Server.create({}, getDocument());
  }
  return sharedEditor;
}

/**
 * Parse a Markdown string into BlockNote blocks. Unrecognised syntax degrades to plain text
 * rather than throwing (BlockNote's parser behaviour), so import never fails on odd input.
 */
export async function markdownToBlocks(markdown: string): Promise<unknown[]> {
  if (converter) return converter.parse(markdown);
  return (await editor()).tryParseMarkdownToBlocks(markdown);
}

/** Render BlockNote blocks to Markdown (lossy view — the JSON file remains the source of truth). */
export async function blocksToMarkdown(blocks: unknown[]): Promise<string> {
  if (converter) return converter.serialize(blocks);
  const ed = await editor();
  return ed.blocksToMarkdownLossy(blocks as Parameters<typeof ed.blocksToMarkdownLossy>[0]);
}
