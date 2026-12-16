// Compare logical changes to a synthetic database. This does not measure physical SSD writes.
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { embedPending, openSearchIndex } from '../dist/index.js';

const dir = await mkdtemp(join(tmpdir(), 'index-write-check-'));
const path = join(dir, 'sample.db');
let index = openSearchIndex(path);
const pageSize = 4096;
let vectors = 0;
const model = {
  model: 'synthetic',
  async embed(texts) {
    vectors += texts.length;
    return texts.map(() => Array(768).fill(0.25));
  },
};
const paragraphs = Array.from({ length: 100 }, (_, i) => `paragraph ${i} ${'text '.repeat(170)}`);
const save = async (hash, tags) => {
  await index.transaction(async () => {
    index.upsert({ path: 'sample.md', title: 'Sample', hash, tags, text: paragraphs.join('\n') });
  });
  await embedPending(index, model);
};
async function measure(label, work) {
  const before = await readFile(path);
  const mtime = async () => (await stat(path, { bigint: true })).mtimeNs;
  const start = await mtime();
  vectors = 0;
  await work();
  const after = await readFile(path);
  let changed = 0;
  for (let i = 0; i < Math.max(before.length, after.length); i += pageSize) {
    if (!before.subarray(i, i + pageSize).equals(after.subarray(i, i + pageSize))) changed++;
  }
  console.log(label, { changed4KiBBlocks: changed, modified: start !== (await mtime()), vectors });
}
try {
  await save('original', []);
  await measure('Reopen and search 10 times', async () => {
    for (let i = 0; i < 10; i++) {
      index.close();
      index = openSearchIndex(path);
      await index.transaction(async () => {
        index.storedHash('sample.md');
      });
      index.search('paragraph');
      await embedPending(index, model);
    }
  });
  await measure('Tag edit', () => save('tagged', ['tag']));
  paragraphs[36] = `changed ${paragraphs[36]}`;
  await measure('Paragraph edit', () => save('edited', ['tag']));
} finally {
  index.close();
  await rm(dir, { recursive: true, force: true });
}
