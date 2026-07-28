/**
 * Plain-text extraction from a BlockNote document. Its own module (rather than living in `search.ts`)
 * because the note-format registry needs it for the cheap derived-view read, and search imports the
 * registry — keeping it here avoids a cycle. Pure: no jsdom, no I/O, so it runs in the Electron main
 * process and in any surface.
 */
/** Recursively pull plain text out of a BlockNote document — no jsdom, so it runs in the main process. */
export function blocksToText(blocks: unknown): string {
  const lines: string[] = [];
  const visitInline = (content: unknown): string => {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) {
      // Table content: { rows: [{ cells: InlineContent[][] }] }.
      if (content && typeof content === 'object' && 'rows' in content) {
        const rows = (content as { rows?: unknown }).rows;
        if (Array.isArray(rows)) {
          return rows
            .map((r) =>
              r && typeof r === 'object' && Array.isArray((r as { cells?: unknown }).cells)
                ? (r as { cells: unknown[] }).cells.map(visitInline).join(' ')
                : '',
            )
            .join(' ');
        }
      }
      return '';
    }
    return content
      .map((node) => {
        if (!node || typeof node !== 'object') return '';
        const n = node as { text?: unknown; content?: unknown };
        if (typeof n.text === 'string') return n.text;
        if (n.content !== undefined) return visitInline(n.content);
        return '';
      })
      .join('');
  };
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const block of list) {
      if (!block || typeof block !== 'object') continue;
      const b = block as { content?: unknown; children?: unknown };
      const text = visitInline(b.content).trim();
      if (text) lines.push(text);
      if (b.children) walk(b.children);
    }
  };
  walk(blocks);
  return lines.join('\n');
}
