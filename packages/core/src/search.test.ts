import { readFile, stat } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmbeddingProvider } from './embeddings.js';
import {
  blocksToText,
  buildMatchQuery,
  chunkText,
  embedPending,
  hybridSearch,
  indexPath,
  openSearchIndex,
  rebuildIndex,
  reindexNote,
  type SearchIndex,
  syncIndex,
} from './search.js';
import { createFixtureVault, type FixtureVault } from './test-support/fixture-vault.js';
import { createNote, openVault, updateNoteBlocks, type Vault } from './vault.js';

describe('blocksToText', () => {
  it('flattens block content and nested children to lines of plain text', () => {
    const blocks = [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Hello ' },
          { type: 'text', text: 'world' },
        ],
      },
      {
        type: 'bulletListItem',
        content: [{ type: 'text', text: 'parent' }],
        children: [{ type: 'bulletListItem', content: [{ type: 'text', text: 'child' }] }],
      },
      { type: 'paragraph', content: [] }, // empty block contributes nothing
    ];
    expect(blocksToText(blocks)).toBe('Hello world\nparent\nchild');
  });

  it('extracts text from links and table cells', () => {
    const blocks = [
      {
        type: 'paragraph',
        content: [{ type: 'link', content: [{ type: 'text', text: 'linked' }] }],
      },
      {
        type: 'table',
        content: {
          rows: [{ cells: [[{ type: 'text', text: 'A1' }], [{ type: 'text', text: 'B1' }]] }],
        },
      },
    ];
    expect(blocksToText(blocks)).toBe('linked\nA1 B1');
  });
});

describe('chunkText', () => {
  it('returns [] for empty text and a single chunk for short text', () => {
    expect(chunkText('   ')).toEqual([]);
    expect(chunkText('one line')).toEqual(['one line']);
  });

  it('splits long text into chunks under the size limit', () => {
    const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkText(long);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1000);
    expect(chunks.join(' ')).toContain('word399');
  });
});

describe('buildMatchQuery', () => {
  it('prefix-matches alphanumeric tokens and rejects empty/punctuation-only queries', () => {
    expect(buildMatchQuery('Hello World')).toBe('hello* world*');
    expect(buildMatchQuery('  !!! ')).toBeNull();
    // Would-be FTS operators are lowercased to plain terms, not operators.
    expect(buildMatchQuery('cats AND dogs')).toBe('cats* and* dogs*');
  });
});

describe('search index (FTS)', () => {
  let fixture: FixtureVault;
  let vault: Vault;
  let index: SearchIndex;

  beforeEach(async () => {
    fixture = await createFixtureVault();
    vault = openVault(fixture.root);
    index = openSearchIndex(indexPath(vault));
  });
  afterEach(async () => {
    index.close();
    await fixture.cleanup();
  });

  it('rebuilds from files and finds notes by keyword with a snippet', async () => {
    await rebuildIndex(vault, index);
    const hits = index.search('vault core');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.path).toBe('Journal/2026-07-07.note.json');
    expect(hits[0]?.title).toBe('Monday');
    // Matched terms are wrapped in the private-use markers (not '[' ']', which can occur in text).
    expect(hits[0]?.snippet).toContain('\uE000');
    // A term in no note returns nothing.
    expect(index.search('zzznonexistent')).toEqual([]);
  });

  it('serialises writes and accepts a watcher batch after rollback without pruning unrelated notes', async () => {
    await rebuildIndex(vault, index);
    const before = index.indexedPaths().sort();
    const failed = index.transaction(async () => {
      index.clear();
      await Promise.resolve();
      throw new Error('cancelled');
    });
    const path = 'Journal/2026-07-07.note.json';
    const batch = syncIndex(vault, index, [path, path]);
    await expect(failed).rejects.toThrow('cancelled');
    await batch;
    expect(index.indexedPaths().sort()).toEqual(before);
  });

  it('matches empty notes by title and filename without matching the storage extension', () => {
    index.upsert({
      path: 'Editor.note.json',
      title: 'Keyboard shortcuts',
      tags: [],
      hash: '1',
      text: '',
    });
    expect(index.search('keyboard shortcuts')[0]?.path).toBe('Editor.note.json');
    expect(index.search('editor')[0]?.title).toBe('Keyboard shortcuts');
    expect(index.search('note')).toEqual([]);
  });

  it('skips reindex when a note is unchanged, reindexes when it changes (incremental)', async () => {
    await rebuildIndex(vault, index);
    const path = 'Journal/2026-07-07.note.json';
    expect(await reindexNote(vault, index, path)).toBe(false); // unchanged → skipped

    await updateNoteBlocks(vault, path, [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'quantum entanglement notes', styles: {} }],
      },
    ]);
    expect(await reindexNote(vault, index, path)).toBe(true); // changed → reindexed
    expect(index.search('quantum').map((h) => h.path)).toContain(path);
    expect(index.search('vault core')).toEqual([]); // old text gone
  });

  it('leaves the index untouched across reopens, duplicate watcher events and searches', async () => {
    await syncIndex(vault, index);
    await embedPending(index, fakeProvider);
    const path = indexPath(vault);
    index.close();
    const before = await stat(path, { bigint: true });
    index = openSearchIndex(path);
    const writes = vi.spyOn(index, 'transaction');
    await syncIndex(vault, index);
    const note = 'Journal/2026-07-07.note.json';
    await syncIndex(vault, index, [note, note]);
    expect(index.search('vault core')).toHaveLength(1);
    await embedPending(index, fakeProvider);
    expect(writes).not.toHaveBeenCalled();
    expect((await stat(path, { bigint: true })).mtimeNs).toEqual(before.mtimeNs);
  });

  it('does not overwrite a newer revision committed by a second process during a scan', async () => {
    const path = 'Journal/2026-07-07.note.json';
    const other = openSearchIndex(indexPath(vault));
    const commit = index.transaction;
    try {
      vi.spyOn(index, 'transaction').mockImplementationOnce(async (fn) => {
        await updateNoteBlocks(vault, path, [
          { type: 'paragraph', content: [{ type: 'text', text: 'laterrevision', styles: {} }] },
        ]);
        await syncIndex(vault, other, [path]);
        await commit(fn);
      });
      await syncIndex(vault, index);
      expect(index.search('laterrevision')[0]?.path).toBe(path);
      expect(index.search('vault core')).toEqual([]);
    } finally {
      other.close();
    }
  });

  it('keeps vectors for retained passages across tag edits, reordering and duplicate removal', async () => {
    const path = 'large.md';
    const passage = (word: string) => word.padEnd(850, 'x');
    const reef = passage('reef');
    const peak = passage('peak');
    const save = (tags: string[], parts: string[]) =>
      index.transaction(async () => {
        index.upsert({
          path,
          title: 'Sample',
          tags,
          hash: JSON.stringify([tags, parts]),
          text: parts.join('\n'),
        });
      });
    await save([], [reef, peak, reef]);
    await embedPending(index, fakeProvider);
    await save(['tag'], [reef, peak, reef]);
    expect(index.stats()).toEqual({ notes: 1, chunks: 3, embedded: 3 });
    expect(index.graphNotes()[0]?.tags).toEqual(['tag']);
    await save([], [peak, reef, passage('storm')]);
    expect(index.stats()).toEqual({ notes: 1, chunks: 3, embedded: 2 });
    expect(index.pendingChunks(fakeProvider.model, 10).map((c) => c.text)).toEqual([
      passage('storm'),
    ]);
    await save([], [peak]);
    expect(index.search('reef')).toEqual([]);
    expect(index.search('peak')).toHaveLength(1);
    expect(index.stats()).toEqual({ notes: 1, chunks: 1, embedded: 1 });
    await save([], []);
    expect(index.stats()).toEqual({ notes: 1, chunks: 0, embedded: 0 });
  });

  it('wraps matched terms in private-use markers, leaving literal brackets intact', async () => {
    await createNote(vault, 'Code/arr.note.json', { title: 'Arr', blocks: [] });
    await updateNoteBlocks(vault, 'Code/arr.note.json', [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'arr[i] holds xylophone data', styles: {} }],
      },
    ]);
    await reindexNote(vault, index, 'Code/arr.note.json');
    const snippet = index.search('xylophone')[0]?.snippet ?? '';
    expect(snippet).toContain('xylophone'); // matched term wrapped in the markers
    expect(snippet).toContain('arr[i]'); // literal "[" from the note text is untouched
  });

  it('removes a note from the index when its file is gone', async () => {
    await rebuildIndex(vault, index);
    await createNote(vault, 'Temp/scratch.note.json', { title: 'Scratch', blocks: [] });
    await updateNoteBlocks(vault, 'Temp/scratch.note.json', [
      { type: 'paragraph', content: [{ type: 'text', text: 'ephemeral marker', styles: {} }] },
    ]);
    await reindexNote(vault, index, 'Temp/scratch.note.json');
    expect(index.search('ephemeral').length).toBe(1);

    index.remove('Temp/scratch.note.json');
    expect(index.search('ephemeral')).toEqual([]);
  });

  it('operations on a closed index are safe no-ops, not "database closed" errors', async () => {
    await rebuildIndex(vault, index);
    index.close();
    expect(index.isOpen()).toBe(false);
    // A vault switch / HMR reload can close an index while a syncIndex is mid-loop; the closed index
    // must degrade to no-ops rather than throw, and a sync against it must stop cleanly.
    expect(index.search('vault')).toEqual([]);
    expect(index.storedHash('Journal/2026-07-07.note.json')).toBeNull();
    expect(index.indexedPaths()).toEqual([]);
    expect(() =>
      index.upsert({ path: 'x.note.json', title: 'x', tags: [], hash: 'h', text: 't' }),
    ).not.toThrow();
    await expect(syncIndex(vault, index)).resolves.toBeUndefined();
    // reopen so afterEach closes a live handle
    index = openSearchIndex(indexPath(vault));
  });

  it('deleting the index file and rebuilding reproduces equivalent results (derived)', async () => {
    await rebuildIndex(vault, index);
    const before = index.search('kickoff').map((h) => h.path);
    index.close();

    // Fresh index over the same files → same results (proves it is fully derived).
    const rebuilt = openSearchIndex(indexPath(vault));
    await rebuildIndex(vault, rebuilt);
    const after = rebuilt.search('kickoff').map((h) => h.path);
    rebuilt.close();
    // reopen the shared handle so afterEach can close it cleanly
    index = openSearchIndex(indexPath(vault));

    expect(after).toEqual(before);
    expect(after).toContain('Projects/alpha/index.note.json');

    // sanity: the index really is a file on disk
    await expect(readFile(indexPath(vault))).resolves.toBeInstanceOf(Buffer);
  });
});

// A deterministic stand-in for a real embedding endpoint: maps text to a 3-D topic vector by keyword
// so cosine ordering is predictable without any network.
const fakeProvider: EmbeddingProvider = {
  model: 'fake-topic-v1',
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => {
      const s = t.toLowerCase();
      if (/ocean|sea|water|blue|tide/.test(s)) return [1, 0, 0];
      if (/mountain|peak|rock|climb|summit/.test(s)) return [0, 1, 0];
      return [0, 0, 1];
    });
  },
};

describe('semantic + hybrid search (embeddings, ADR 0007)', () => {
  let fixture: FixtureVault;
  let vault: Vault;
  let index: SearchIndex;

  beforeEach(async () => {
    fixture = await createFixtureVault();
    vault = openVault(fixture.root);
    index = openSearchIndex(indexPath(vault));
    await createNote(vault, 'Nature/reef.note.json', { title: 'Reef' });
    await updateNoteBlocks(vault, 'Nature/reef.note.json', [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'the vast blue tide rolls in', styles: {} }],
      },
    ]);
    await createNote(vault, 'Nature/ridge.note.json', { title: 'Ridge' });
    await updateNoteBlocks(vault, 'Nature/ridge.note.json', [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'climbing the rocky summit', styles: {} }],
      },
    ]);
    await rebuildIndex(vault, index);
  });
  afterEach(async () => {
    index.close();
    await fixture.cleanup();
  });

  it('embedPending fills every chunk, then reports zero pending', async () => {
    expect(index.pendingCount(fakeProvider.model)).toBeGreaterThan(0);
    const progress: number[] = [];
    await embedPending(index, fakeProvider, (p) => progress.push(p.done));
    expect(index.pendingCount(fakeProvider.model)).toBe(0);
    expect(progress.at(-1)).toBeGreaterThan(0);
  });

  it('opens a legacy WASM index with built-in SQLite and preserves vectors across rollback', async () => {
    index.close();
    const path = indexPath(vault);
    index = openSearchIndex(path, 'wasm');
    await rebuildIndex(vault, index);
    await embedPending(index, fakeProvider);
    const before = index.stats();
    index.close();
    index = openSearchIndex(path);
    expect(index.stats()).toEqual(before);
    expect(index.search('summit')[0]?.path).toBe('Nature/ridge.note.json');
    expect(index.pendingCount(fakeProvider.model)).toBe(0);
    await index.transaction(async () => index.remove('Nature/ridge.note.json'));
    index.close();
    index = openSearchIndex(path, 'wasm');
    expect(index.search('summit')).toEqual([]);
    expect(index.semanticHits([1, 0, 0], fakeProvider.model)[0]?.path).toBe(
      'Nature/reef.note.json',
    );
  });

  it('rebuilding clears vectors even when SQLite reuses the chunk ids', async () => {
    await embedPending(index, fakeProvider);
    await rebuildIndex(vault, index);
    expect(index.stats().embedded).toBe(0);
    expect(index.pendingCount(fakeProvider.model)).toBe(index.stats().chunks);
  });

  it('drops a response after switching providers and does not report completion', async () => {
    let active = true;
    const progress: number[] = [];
    await embedPending(
      index,
      {
        model: fakeProvider.model,
        async embed(texts) {
          active = false;
          return fakeProvider.embed(texts);
        },
      },
      (p) => progress.push(p.done),
      () => active,
    );
    expect(index.stats().embedded).toBe(0);
    expect(progress).toEqual([0]);
  });

  it('discards a late response for a chunk replaced during inference', async () => {
    index.clear();
    const entry = { path: 'sample.md', title: 'Sample', tags: [], hash: '1', text: 'ocean' };
    index.upsert(entry);
    let calls = 0;
    await embedPending(index, {
      model: fakeProvider.model,
      async embed(texts) {
        if (++calls === 1) index.upsert({ ...entry, hash: '2', text: 'mountain' });
        return fakeProvider.embed(texts);
      },
    });
    expect(calls).toBe(2);
    expect(index.semanticHits([0, 1, 0], fakeProvider.model)[0]?.score).toBeCloseTo(1);
  });

  it('honours the provider batch limit, so progress moves per batch not per 64', async () => {
    const batched = { ...fakeProvider, maxBatch: () => 4 };
    const sizes: number[] = [];
    const spy = {
      ...batched,
      embed: async (texts: string[]) => {
        sizes.push(texts.length);
        return batched.embed(texts);
      },
    };
    await embedPending(index, spy);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4);
  });

  it('stores a page of vectors in one transaction, not one commit per chunk', async () => {
    // Regression guard: per-chunk auto-commit meant a WAL fsync per vector — 26 s for 521 chunks
    // with an instant embedder, which froze the app's main process (LEARNINGS). The bound is ~50×
    // the fixed cost, so this fails on a return to per-chunk commits, not on a slow machine.
    const many = Array.from({ length: 400 }, (_, i) => ({
      path: `Bulk/note-${i}.note.json`,
      title: `Bulk ${i}`,
      tags: [],
      hash: `h${i}`,
      text: `Chunk text number ${i} for the bulk embedding pass.`,
    }));
    await index.transaction(async () => {
      for (const entry of many) index.upsert(entry);
    });
    const pending = index.pendingCount(fakeProvider.model);
    expect(pending).toBeGreaterThanOrEqual(400);

    const started = performance.now();
    await embedPending(index, fakeProvider);
    const elapsed = performance.now() - started;

    expect(index.pendingCount(fakeProvider.model)).toBe(0);
    expect(elapsed).toBeLessThan(8000);
  }, 30_000);

  it('finds a note by meaning with no keyword overlap (semantic leg)', async () => {
    await embedPending(index, fakeProvider);
    // "ocean" appears in neither note; keyword search finds nothing…
    expect(index.search('ocean')).toEqual([]);
    // …but semantically it maps to the ocean-topic note.
    const hits = await hybridSearch(index, 'ocean', fakeProvider);
    expect(hits[0]?.path).toBe('Nature/reef.note.json');
  });

  it('hybridSearch without a provider is exactly keyword search', async () => {
    await embedPending(index, fakeProvider);
    const hybrid = await hybridSearch(index, 'summit', null);
    expect(hybrid.map((h) => h.path)).toEqual(index.search('summit').map((h) => h.path));
    expect(hybrid[0]?.path).toBe('Nature/ridge.note.json'); // keyword match
  });

  it('drops embeddings when a note is removed', async () => {
    await embedPending(index, fakeProvider);
    index.remove('Nature/reef.note.json');
    const hits = await hybridSearch(index, 'ocean', fakeProvider);
    expect(hits.map((h) => h.path)).not.toContain('Nature/reef.note.json');
  });
});
