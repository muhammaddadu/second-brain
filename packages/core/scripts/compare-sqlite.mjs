import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSearchIndex } from '../dist/index.js';

const dir = await mkdtemp(join(tmpdir(), 'sqlite-comparison-'));
const notes = Array.from({ length: 1000 }, (_, n) => ({
  path: `plans/query-${n}.md`,
  title: `Note ${n}`,
  text: `topic${n} Practical notes on coding agents, SQLite full text and semantic search. `.repeat(
    7,
  ),
  tags: [],
  hash: String(n),
}));
console.log('Engine, write 1,000 notes (ms), median query (ms), p95 query (ms)');
try {
  for (const engine of ['wasm', 'builtin', 'builtin', 'wasm', 'wasm', 'builtin']) {
    const file = join(dir, `${engine}.db`);
    const db = openSearchIndex(file, engine);
    let now = performance.now();
    await db.transaction(async () => {
      db.clear();
      for (const row of notes) db.upsert(row);
    });
    const insert = performance.now() - now;
    const query = [];
    for (let i = 0; i < 75; i++) {
      now = performance.now();
      const hits = db.search(`topic${i + 400}`);
      query.push(performance.now() - now);
      if (!hits.length) throw Error('No matches');
    }
    query.sort((a, b) => a - b);
    console.log(engine, Math.round(insert), query[37].toFixed(2), query[71].toFixed(2));
    db.close();
    const other = openSearchIndex(file, engine === 'wasm' ? 'builtin' : 'wasm');
    if (other.stats().notes !== notes.length || other.search('topic431')[0]?.title !== 'Note 431')
      throw Error('Incompatible index');
    other.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
