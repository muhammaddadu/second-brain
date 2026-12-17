/**
 * Derived search index (E4) — a single-file SQLite database (`.brain/index.db`) providing full-text
 * (FTS5) retrieval over note text, in `packages/core` so the app, CLI, and MCP query one
 * implementation. The index is *entirely derived* from the note files (ADR 0002 files-first): it can
 * be deleted and rebuilt to reproduce equivalent results, and never holds a fact the files don't.
 * Use the SQLite bundled with Node on supported runtimes. The portable WASM engine can read
 * the same derived files when the native handle is closed (ADR 0015).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { SQLInputValue, StatementSync } from 'node:sqlite';
import { drawingText } from './drawing.js';
import {
  cosineSimilarity,
  decodeVector,
  type EmbeddingProvider,
  encodeVector,
  fuseRankings,
} from './embeddings.js';
import { noteFormatForPath } from './note-format.js';
import {
  BRAIN_DIR,
  DRAWING_EXTENSION,
  INDEX_DB,
  isDrawing,
  NOTE_EXTENSIONS,
  noteDisplayName,
  noteTitle,
  SNIPPET_CLOSE,
  SNIPPET_OPEN,
} from './paths.js';
import { collectNotePaths, listTree } from './tree.js';
import { resolveNotePath, type Vault } from './vault.js';

// node-sqlite3-wasm is CommonJS and its ambient .d.ts doesn't export cleanly under NodeNext ESM;
// require it and type the exact surface we use (avoids interop guesswork and documents the contract).
interface SqliteRunResult {
  lastInsertRowid: number | bigint;
}
interface SqliteDatabase {
  exec(sql: string): void;
  run(sql: string, values?: SQLInputValue[]): SqliteRunResult;
  all(sql: string, values?: SQLInputValue[]): Array<Record<string, unknown>>;
  get(sql: string, values?: SQLInputValue[]): Record<string, unknown> | null;
  close(): void;
}
interface Sqlite3Module {
  Database: new (filename?: string) => SqliteDatabase;
}

/** Longest chunk we index; longer note text is split on line boundaries into pieces this size. */
const MAX_CHUNK_CHARS = 1000;

/** Upper bound on matching chunk rows scanned per query before de-duping to distinct notes. Far
 * above any sane result `limit`, so distinct-note count is not truncated, while bounding memory. */
const SCAN_CAP = 1000;

/** One search result: the note, a highlighted snippet, and a relevance score (higher = better). */
export interface SearchHit {
  path: string;
  title: string;
  snippet: string;
  score: number;
  /** How the note matched — set by {@link hybridSearch} so UIs can show that semantics contributed. */
  similarity?: number;
  matched?: 'keyword' | 'semantic' | 'both';
}

/** What the index needs to (re)index one note. */
export interface IndexEntry {
  path: string;
  title: string;
  tags: string[];
  hash: string;
  text: string;
}

/** The derived index handle. All methods are synchronous (SQLite); construct via {@link openSearchIndex}. */
export interface SearchIndex {
  /** Update a note and retain matching chunks and vectors. */
  upsert(entry: IndexEntry): void;
  /** Drop a note's index entries (for a delete/move-away). */
  remove(path: string): void;
  /** The content hash last indexed for a path, or null if unindexed — drives incremental reindex. */
  storedHash(path: string): string | null;
  /** Snapshot before a full scan so a late prune cannot erase a concurrent addition. */
  indexedHashes(): Map<string, string>;
  /** All indexed note paths (for pruning entries whose files are gone). */
  indexedPaths(): string[];
  /** Empty the whole index (used before a full rebuild). */
  clear(): void;
  /** Run `fn` inside one SQLite transaction — batches many writes into a single commit (fast bulk index). */
  transaction(fn: () => Promise<void>): Promise<void>;
  /** Keyword search: distinct notes ranked best-first, each with a snippet. */
  search(query: string, limit?: number): SearchHit[];
  /** Chunks with no embedding for `model` yet (the work list for {@link embedPending}). */
  pendingChunks(model: string, limit: number): Array<{ id: number; text: string }>;
  /** How many chunks still need an embedding for `model` (for progress). */
  pendingCount(model: string): number;
  /** Store one chunk's vector for `model`. */
  setEmbedding(chunkId: number, model: string, vec: number[], expectedText?: string): void;
  /** Semantic search: distinct notes ranked by cosine similarity to `queryVec` for `model`. */
  semanticHits(queryVec: number[], model: string, limit?: number): SearchHit[];
  /** All indexed notes with their tags — the nodes of the knowledge graph. */
  graphNotes(): Array<{ path: string; title: string; tags: string[] }>;
  /** One vector per note (mean of its chunk vectors) for `model` — for semantic graph edges. */
  noteVectors(model: string): Array<{ path: string; vec: number[] }>;
  /** Drop all vectors (keeps keyword index) — for "clear semantic index" / a model change. */
  clearEmbeddings(): void;
  /** Counts for the UI: indexed notes, total chunks, and how many chunks have an embedding. */
  stats(model?: string): { notes: number; chunks: number; embedded: number };
  /** Whether the underlying database is still open (false after {@link SearchIndex.close}). */
  isOpen(): boolean;
  close(): void;
}

export { blocksToText } from './blocks-text.js';

/** Split note text into retrieval chunks of at most {@link MAX_CHUNK_CHARS}, on line/word boundaries. */
export function chunkText(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const chunks: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const rawLine of trimmed.split('\n')) {
    // Hard-split a single line longer than the limit on word boundaries.
    let line = rawLine;
    while (line.length > MAX_CHUNK_CHARS) {
      const slice = line.slice(0, MAX_CHUNK_CHARS);
      const cut = slice.lastIndexOf(' ');
      const head = cut > 0 ? slice.slice(0, cut) : slice;
      flush();
      chunks.push(head.trim());
      line = line.slice(head.length);
    }
    if (current.length + line.length + 1 > MAX_CHUNK_CHARS) flush();
    current += (current ? '\n' : '') + line;
  }
  flush();
  return chunks;
}

/** Turn a user query into an FTS5 MATCH expression: prefix-match each word, ANDed. Null if empty. */
export function buildMatchQuery(query: string): string | null {
  const tokens = query.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!tokens || tokens.length === 0) return null;
  // Tokens are alphanumeric only, so they carry no FTS5 operators — safe to append the prefix `*`.
  return tokens.map((t) => `${t}*`).join(' ');
}

/** Keep each note's best (first) hit from a ranked list, up to `limit` distinct notes. */
function dedupeByPath(ranked: SearchHit[], limit: number): SearchHit[] {
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  for (const hit of ranked) {
    if (!hit.path || seen.has(hit.path)) continue;
    seen.add(hit.path);
    hits.push(hit);
    if (hits.length >= limit) break;
  }
  return hits;
}

/** The SQL strings in this module are fixed. Cache their prepared statements for this handle
 * so a large vault pays preparation cost once, including the repeated chunk and FTS writes. */
function connect(path: string, engine: 'builtin' | 'wasm'): SqliteDatabase {
  const require = createRequire(import.meta.url);
  if (engine === 'wasm') {
    const { Database }: Sqlite3Module = require('node-sqlite3-wasm');
    return new Database(path);
  }
  const { DatabaseSync }: typeof import('node:sqlite') = require('node:sqlite');
  const connection = new DatabaseSync(path);
  const statements = new Map<string, StatementSync>();
  function statement(sql: string) {
    const cached = statements.get(sql);
    if (cached) return cached;
    const prepared = connection.prepare(sql);
    statements.set(sql, prepared);
    return prepared;
  }
  return {
    exec: (sql) => connection.exec(sql),
    run: (sql, values = []) => statement(sql).run(...values),
    all: (sql, values = []) => statement(sql).all(...values),
    get: (sql, values = []) => statement(sql).get(...values) ?? null,
    close: () => {
      statements.clear();
      connection.close();
    },
  };
}

/** Open the derived SQLite index. Alternative runtimes can explicitly select WASM. */
export function openSearchIndex(
  dbPath: string,
  engine: 'builtin' | 'wasm' = 'builtin',
): SearchIndex {
  const db = connect(dbPath, engine);
  // The previous WASM VFS cannot open a WAL database. Use SQLite's rollback journal
  // to preserve both upgrade and downgrade without re-embedding the vault.
  db.exec(`
    PRAGMA busy_timeout = 1500;
    PRAGMA journal_mode = DELETE;
    CREATE TABLE IF NOT EXISTS notes (path TEXT PRIMARY KEY, title TEXT, tags TEXT, hash TEXT);
    CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, path TEXT, pos INTEGER, text TEXT);
    CREATE INDEX IF NOT EXISTS chunks_by_path ON chunks (path);
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text);
    CREATE TABLE IF NOT EXISTS embeddings (chunk_id INTEGER PRIMARY KEY, model TEXT, vec BLOB);
  `);

  // Guard every operation on `open`: a vault switch / HMR reload can close this index while an
  // in-flight syncIndex is mid-loop (awaiting a file read). Rather than throw "Database already
  // closed", closed-index operations become safe no-ops — the superseding index owns the work.
  let open = true;
  // A provider can finish while a watcher batch is awaiting file reads. Serialize transactions
  // on this handle only. Provider/network work always runs outside the write queue.
  let writes = Promise.resolve();

  function remove(path: string): void {
    if (!open) return;
    db.run('DELETE FROM embeddings WHERE chunk_id IN (SELECT id FROM chunks WHERE path = ?)', [
      path,
    ]);
    db.run('DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE path = ?)', [path]);
    db.run('DELETE FROM chunks WHERE path = ?', [path]);
    db.run('DELETE FROM notes WHERE path = ?', [path]);
  }

  // Retain each equal passage once, even when an insertion moves it or the note contains
  // repeated text. The embedding depends only on the passage and model, never its position.
  function updateChunks(path: string, chunks: string[]) {
    const previous = new Map<string, Array<{ id: number; pos: number }>>();
    for (const row of db.all('SELECT id,pos,text FROM chunks WHERE path = ? ORDER BY pos DESC', [
      path,
    ])) {
      if (typeof row.text !== 'string') continue;
      const matches = previous.get(row.text) ?? [];
      matches.push({ id: Number(row.id), pos: Number(row.pos) });
      previous.set(row.text, matches);
    }
    chunks.forEach((text, pos) => {
      const match = previous.get(text)?.pop();
      if (match) {
        if (match.pos !== pos) db.run('UPDATE chunks SET pos = ? WHERE id = ?', [pos, match.id]);
        return;
      }
      const { lastInsertRowid } = db.run('INSERT INTO chunks (path, pos, text) VALUES (?, ?, ?)', [
        path,
        pos,
        text,
      ]);
      db.run('INSERT INTO chunks_fts (rowid, text) VALUES (?, ?)', [lastInsertRowid, text]);
    });
    for (const matches of previous.values()) {
      for (const { id } of matches) {
        db.run('DELETE FROM embeddings WHERE chunk_id = ?', [id]);
        db.run('DELETE FROM chunks_fts WHERE rowid = ?', [id]);
        db.run('DELETE FROM chunks WHERE id = ?', [id]);
      }
    }
  }

  return {
    upsert(entry: IndexEntry): void {
      if (!open) return;
      db.run(
        `INSERT INTO notes (path, title, tags, hash) VALUES (?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET title = excluded.title, tags = excluded.tags, hash = excluded.hash`,
        [entry.path, entry.title, entry.tags.join(' '), entry.hash],
      );
      updateChunks(entry.path, chunkText(entry.text));
    },
    remove,
    storedHash(path: string): string | null {
      if (!open) return null;
      const row = db.get('SELECT hash FROM notes WHERE path = ?', [path]);
      return row && typeof row.hash === 'string' ? row.hash : null;
    },
    indexedHashes() {
      const hashes = new Map<string, string>();
      if (open)
        for (const row of db.all('SELECT path,hash FROM notes')) {
          if (typeof row.path === 'string' && typeof row.hash === 'string')
            hashes.set(row.path, row.hash);
        }
      return hashes;
    },
    indexedPaths(): string[] {
      if (!open) return [];
      return db
        .all('SELECT path FROM notes')
        .map((r) => r.path)
        .filter((p): p is string => typeof p === 'string');
    },
    clear(): void {
      if (!open) return;
      db.exec(
        'DELETE FROM embeddings; DELETE FROM chunks_fts; DELETE FROM chunks; DELETE FROM notes;',
      );
    },
    transaction(fn: () => Promise<void>): Promise<void> {
      const next = writes.then(async () => {
        if (!open) return;
        db.exec('BEGIN IMMEDIATE');
        try {
          await fn();
          if (open) db.exec('COMMIT');
        } catch (error) {
          if (open) db.exec('ROLLBACK');
          throw error;
        }
      });
      writes = next.catch(() => {}); // report to this caller without poisoning later batches
      return next;
    },
    search(query: string, limit = 20): SearchHit[] {
      if (!open) return [];
      const match = buildMatchQuery(query);
      if (!match) return [];
      // FTS5 aux functions (bm25/snippet) need the live match cursor, so they can't be used through
      // a GROUP BY / aggregate. Instead scan matching chunks best-first and de-dupe to distinct notes
      // in JS, keeping each note's best (first) chunk. SCAN_CAP bounds memory on very common terms
      // while staying far above `limit`, so we still surface `limit` distinct notes.
      const rows = db.all(
        `SELECT c.path AS path, n.title AS title,
                snippet(chunks_fts, 0, ?, ?, '…', 12) AS snippet,
                bm25(chunks_fts) AS rank
         FROM chunks_fts
         JOIN chunks c ON c.id = chunks_fts.rowid
         JOIN notes n ON n.path = c.path
         WHERE chunks_fts MATCH ?
         ORDER BY rank
         LIMIT ?`,
        [SNIPPET_OPEN, SNIPPET_CLOSE, match, SCAN_CAP],
      );
      const candidates: SearchHit[] = rows.map((row) => {
        const path = typeof row.path === 'string' ? row.path : '';
        return {
          path,
          title: typeof row.title === 'string' ? row.title : noteTitle(path, undefined),
          snippet: typeof row.snippet === 'string' ? row.snippet : '',
          // bm25 is negative (lower = better); flip so higher = more relevant for callers.
          score: -(typeof row.rank === 'number' ? row.rank : 0),
        };
      });
      // Include empty notes and filenames, even when the title is absent from the body.
      // Prefer exact names, and preserve highlighted body snippets on overlapping hits.
      const needle = query.trim();
      // Strip registered suffixes before matching so "note" does not match every JSON file.
      const extensions = [...NOTE_EXTENSIONS, DRAWING_EXTENSION];
      const stem = `CASE ${extensions.map(() => 'WHEN substr(path,-?)=? THEN substr(path,1,length(path)-?)').join(' ')} ELSE path END`;
      const names = db.all(
        `SELECT path,title,substr((SELECT text FROM chunks WHERE path=notes.path ORDER BY pos LIMIT 1),1,160) AS excerpt
        FROM notes WHERE instr(lower(title),lower(?))>0 OR instr(lower(${stem}),lower(?))>0
        ORDER BY title = ? COLLATE NOCASE DESC, length(title), path LIMIT ?`,
        [
          needle,
          ...extensions.flatMap((ext) => [ext.length, ext, ext.length]),
          needle,
          needle,
          limit,
        ],
      );
      const bodies = new Map(
        candidates
          .slice()
          .reverse()
          .map((hit) => [hit.path, hit]),
      );
      const named: SearchHit[] = [];
      for (const row of names) {
        if (typeof row.path !== 'string') continue;
        const body = bodies.get(row.path);
        const title = noteTitle(row.path, row.title);
        const hit = body ?? {
          path: row.path,
          title,
          snippet: typeof row.excerpt === 'string' ? row.excerpt : '',
          score: 0,
        };
        if (
          [title, noteDisplayName(row.path)].some(
            (name) => name.toLowerCase() === needle.toLowerCase(),
          )
        )
          named.push(hit);
        else if (!body) candidates.push(hit);
      }
      return dedupeByPath([...named, ...candidates], limit);
    },
    pendingChunks(model: string, limit: number): Array<{ id: number; text: string }> {
      if (!open) return [];
      return db
        .all(
          `SELECT c.id AS id, c.text AS text FROM chunks c
           LEFT JOIN embeddings e ON e.chunk_id = c.id AND e.model = ?
           WHERE e.chunk_id IS NULL
           LIMIT ?`,
          [model, limit],
        )
        .map((r) => ({ id: Number(r.id), text: typeof r.text === 'string' ? r.text : '' }));
    },
    pendingCount(model: string): number {
      if (!open) return 0;
      const row = db.get(
        `SELECT count(*) AS n FROM chunks c
         LEFT JOIN embeddings e ON e.chunk_id = c.id AND e.model = ?
         WHERE e.chunk_id IS NULL`,
        [model],
      );
      return row && typeof row.n === 'number' ? row.n : 0;
    },
    setEmbedding(chunkId: number, model: string, vec: number[], expectedText?: string): void {
      if (!open) return;
      // Row ids can be reused after a delete or edit while the provider is running.
      db.run(
        `INSERT OR REPLACE INTO embeddings (chunk_id, model, vec)
         SELECT id, ?, ? FROM chunks WHERE id = ? AND (? IS NULL OR text = ?)`,
        [model, encodeVector(vec), chunkId, expectedText ?? null, expectedText ?? null],
      );
    },
    semanticHits(queryVec: number[], model: string, limit = 20): SearchHit[] {
      if (!open) return [];
      const rows = db.all(
        `SELECT c.path AS path, n.title AS title, c.text AS text, e.vec AS vec
         FROM embeddings e
         JOIN chunks c ON c.id = e.chunk_id
         JOIN notes n ON n.path = c.path
         WHERE e.model = ?`,
        [model],
      );
      const scored = rows
        .map((row) => {
          const vec = row.vec instanceof Uint8Array ? decodeVector(row.vec) : null;
          return {
            path: typeof row.path === 'string' ? row.path : '',
            title: typeof row.title === 'string' ? row.title : '',
            text: typeof row.text === 'string' ? row.text : '',
            score: vec ? cosineSimilarity(queryVec, vec) : 0,
          };
        })
        .filter((s) => s.path)
        .sort((a, b) => b.score - a.score)
        .map((s) => ({
          path: s.path,
          title: s.title || noteTitle(s.path, undefined),
          snippet: s.text.slice(0, 160),
          score: s.score,
        }));
      return dedupeByPath(scored, limit);
    },
    graphNotes(): Array<{ path: string; title: string; tags: string[] }> {
      if (!open) return [];
      return db.all('SELECT path, title, tags FROM notes').map((r) => ({
        path: typeof r.path === 'string' ? r.path : '',
        title: typeof r.title === 'string' ? r.title : '',
        tags: typeof r.tags === 'string' && r.tags ? r.tags.split(' ').filter(Boolean) : [],
      }));
    },
    noteVectors(model: string): Array<{ path: string; vec: number[] }> {
      if (!open) return [];
      const rows = db.all(
        `SELECT c.path AS path, e.vec AS vec
         FROM embeddings e JOIN chunks c ON c.id = e.chunk_id
         WHERE e.model = ?`,
        [model],
      );
      // Average each note's chunk vectors into one note-level vector.
      const sums = new Map<string, { sum: number[]; count: number }>();
      for (const row of rows) {
        const path = typeof row.path === 'string' ? row.path : '';
        if (!path || !(row.vec instanceof Uint8Array)) continue;
        const vec = decodeVector(row.vec);
        const acc = sums.get(path);
        if (!acc) {
          sums.set(path, { sum: [...vec], count: 1 });
        } else {
          for (let i = 0; i < vec.length; i += 1) acc.sum[i] = (acc.sum[i] ?? 0) + (vec[i] ?? 0);
          acc.count += 1;
        }
      }
      return [...sums.entries()].map(([path, { sum, count }]) => ({
        path,
        vec: sum.map((v) => v / count),
      }));
    },
    clearEmbeddings(): void {
      if (!open) return;
      db.exec('DELETE FROM embeddings;');
    },
    stats(model?: string): { notes: number; chunks: number; embedded: number } {
      if (!open) return { notes: 0, chunks: 0, embedded: 0 };
      const num = (sql: string, values?: SQLInputValue[]): number => {
        const row = db.get(sql, values);
        return row && typeof row.n === 'number' ? row.n : 0;
      };
      // `embedded` counts vectors for the *active* model when given — old vectors from a previous
      // model shouldn't inflate "N of M embedded" for the model actually in use.
      const embedded = model
        ? num('SELECT count(*) AS n FROM embeddings WHERE model = ?', [model])
        : num('SELECT count(*) AS n FROM embeddings');
      return {
        notes: num('SELECT count(*) AS n FROM notes'),
        chunks: num('SELECT count(*) AS n FROM chunks'),
        embedded,
      };
    },
    isOpen(): boolean {
      return open;
    },
    close(): void {
      if (!open) return;
      open = false;
      db.close();
    },
  };
}

/** Absolute path to a vault's derived index file. */
export function indexPath(vault: Vault): string {
  return join(vault.root, BRAIN_DIR, INDEX_DB);
}

interface IndexChange {
  path: string;
  previous: string | null;
  entry: IndexEntry | null;
}

/** Read and hash outside the write lock. Only confirmed deletions drop an existing entry. */
async function readChange(
  vault: Vault,
  path: string,
  previous: string | null,
): Promise<IndexChange | null> {
  let raw: string;
  try {
    raw = await readFile(resolveNotePath(vault, path), 'utf8');
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return previous === null ? null : { path, previous, entry: null };
    }
    throw error;
  }
  const hash = createHash('sha256').update(raw).digest('hex');
  if (previous === hash) return null;
  const { meta, text } = isDrawing(path)
    ? drawingText(raw)
    : await noteFormatForPath(path).readText(raw);
  return {
    path,
    previous,
    entry: {
      path,
      title: noteTitle(path, meta.title),
      tags: Array.isArray(meta.tags) ? meta.tags.filter((t) => typeof t === 'string') : [],
      hash,
      text,
    },
  };
}

function applyChange(index: SearchIndex, change: IndexChange): boolean {
  // A different process may already have indexed a newer revision while we were reading.
  if (index.storedHash(change.path) !== change.previous) return false;
  if (!change.entry) {
    index.remove(change.path);
    return false;
  }
  index.upsert(change.entry);
  return true;
}

/** Update one note and report whether its content was reindexed. */
export async function reindexNote(
  vault: Vault,
  index: SearchIndex,
  path: string,
): Promise<boolean> {
  const change = await readChange(vault, path, index.storedHash(path));
  if (!change) return false;
  let updated = false;
  await index.transaction(async () => {
    updated = applyChange(index, change);
  });
  return updated;
}

async function readSafely(vault: Vault, path: string, previous: string | null) {
  try {
    return await readChange(vault, path, previous);
  } catch (error) {
    // A malformed note must not prevent the rest of the vault from becoming searchable.
    console.error(`failed to index ${path}:`, error);
    return null;
  }
}

/** A deliberate full rebuild is atomic. Ordinary startup uses incremental sync instead. */
export async function rebuildIndex(vault: Vault, index: SearchIndex): Promise<void> {
  const paths = collectNotePaths(await listTree(vault.root), true);
  await index.transaction(async () => {
    index.clear();
    for (const path of paths) {
      if (!index.isOpen()) return;
      const change = await readSafely(vault, path, null);
      if (change?.entry) index.upsert(change.entry);
    }
  });
}

// Bound memory and lock time during the first import. A steady-state sync takes no write lock.
const INDEX_BATCH = 128;

/** Reconcile files on open or just the final state of a batch of watcher paths. */
export async function syncIndex(
  vault: Vault,
  index: SearchIndex,
  changedPaths?: readonly string[],
): Promise<void> {
  const snapshot = changedPaths ? null : index.indexedHashes();
  const paths = new Set(changedPaths ?? collectNotePaths(await listTree(vault.root), true));
  const changes: IndexChange[] = [];
  async function flush() {
    if (changes.length === 0) return;
    await index.transaction(async () => {
      for (const change of changes) applyChange(index, change);
    });
    changes.length = 0;
  }
  for (const path of paths) {
    if (!index.isOpen()) return;
    const previous = snapshot ? (snapshot.get(path) ?? null) : index.storedHash(path);
    const change = await readSafely(vault, path, previous);
    if (change) changes.push(change);
    if (changes.length >= INDEX_BATCH) await flush();
  }
  // Prune by path, never by opening a file that the vault walk excluded (such as a symlink).
  if (snapshot)
    for (const [path, previous] of snapshot) {
      if (!paths.has(path)) changes.push({ path, previous, entry: null });
      if (changes.length >= INDEX_BATCH) await flush();
    }
  await flush();
}

/** Progress of the (async, network) embedding pass. */
export interface EmbedProgress {
  done: number;
  total: number;
}

/** Upper bound on chunks per provider round-trip during {@link embedPending}. */
const EMBED_PAGE = 64;

/** Let the host's event loop run between pages, so a long pass can't starve IPC or the UI. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Compute and store embeddings for every chunk still missing one for the provider's model (ADR
 * 0007). This is the slow half of indexing — it reports progress and stops if the index is closed
 * (vault switch). Throws if the provider fails, so the caller can surface it.
 *
 * Keep the host responsive, including the desktop search process:
 * - Each page's writes go in **one transaction**. Storing vectors one at a time means a commit
 *   and fsync per chunk: measured at 26 s for 521 chunks with an instant embedder — i.e. the write
 *   path, not inference, was the cost, and the app appeared hung (see LEARNINGS).
 * - The loop **yields between pages**, and page size respects the provider's own batch limit, so
 *   progress moves visibly and queued IPC gets served.
 */
export async function embedPending(
  index: SearchIndex,
  provider: EmbeddingProvider,
  onProgress?: (p: EmbedProgress) => void,
  shouldContinue?: () => boolean,
): Promise<void> {
  const total = index.pendingCount(provider.model);
  if (total === 0) {
    onProgress?.({ done: 0, total: 0 });
    return;
  }
  onProgress?.({ done: 0, total });
  // Report progress at the provider's batch limit, including smaller on-device batches.
  const pageSize = Math.max(1, Math.min(EMBED_PAGE, provider.maxBatch?.() ?? EMBED_PAGE));
  let done = 0;
  while (index.isOpen() && (shouldContinue?.() ?? true)) {
    const batch = index.pendingChunks(provider.model, pageSize);
    if (batch.length === 0) break;
    const vectors = await provider.embed(batch.map((c) => c.text));
    if (!index.isOpen()) return;
    let stored = 0;
    // One commit for the page, not one per chunk.
    await index.transaction(async () => {
      if (shouldContinue && !shouldContinue()) return;
      batch.forEach((chunk, i) => {
        const vec = vectors[i];
        if (vec) {
          index.setEmbedding(chunk.id, provider.model, vec, chunk.text);
          stored += 1;
        }
      });
    });
    // Guard against a misbehaving provider that returns no usable vectors — don't spin forever.
    if (stored === 0) break;
    done += stored;
    onProgress?.({ done: Math.min(done, total), total });
    await yieldToEventLoop();
  }
}

/**
 * Search combining keyword (FTS) and, when a provider is configured, semantic (vector) retrieval,
 * fused by Reciprocal Rank Fusion. Falls back to keyword-only if there's no provider or the query
 * embedding fails — search never hard-fails because embeddings are down. The keyword snippet (with
 * highlight markers) is preferred when a note appears in both legs.
 */
export async function hybridSearch(
  index: SearchIndex,
  query: string,
  provider: EmbeddingProvider | null,
  limit = 20,
): Promise<SearchHit[]> {
  const keyword = index.search(query, limit).map((h) => ({ ...h, matched: 'keyword' as const }));
  if (!provider) return keyword;
  let semantic: SearchHit[] = [];
  try {
    const [queryVec] = await provider.embed([query], 'query');
    if (queryVec)
      semantic = index.semanticHits(queryVec, provider.model, limit).filter((hit) => hit.score > 0);
  } catch (error) {
    console.error('semantic search failed; falling back to keyword only', error);
    return keyword;
  }
  if (semantic.length === 0) return keyword;
  const order = fuseRankings(
    keyword.map((h) => h.path),
    semantic.map((h) => h.path),
  );
  const byPath = new Map<string, SearchHit>();
  for (const hit of semantic)
    byPath.set(hit.path, { ...hit, similarity: hit.score, matched: 'semantic' });
  for (const hit of keyword) {
    // Keyword wins the snippet (it carries highlights); record when semantics also found the note.
    const semanticHit = byPath.get(hit.path);
    byPath.set(
      hit.path,
      semanticHit
        ? { ...hit, matched: 'both', similarity: semanticHit.score }
        : { ...hit, matched: 'keyword' },
    );
  }
  return order
    .slice(0, limit)
    .map((path) => byPath.get(path))
    .filter((hit): hit is SearchHit => hit !== undefined);
}
