/** Offline, opt-in comparison using the same fixtures and scoring rule as Settings. */
import { readFile } from 'node:fs/promises';
import { cosineSimilarity, createEmbeddingAdapter, localModelReady } from '../dist/index.js';
import { LOCAL_MODELS } from '../dist/local-models.js';

const cacheDir = process.env.BRAIN_EMBED_CACHE;
if (!cacheDir) throw new Error('Set BRAIN_EMBED_CACHE to a directory with downloaded models.');
const cases = JSON.parse(
  await readFile(new URL('./coding-questions.json', import.meta.url), 'utf8'),
);
for (const { id: model, correct } of LOCAL_MODELS) {
  if (!localModelReady(cacheDir, model)) {
    console.log(model, 'not downloaded');
    continue;
  }
  const adapter = await createEmbeddingAdapter({
    kind: 'builtin',
    model,
    cacheDir,
    localFilesOnly: true,
  });
  const docs = await adapter.embed(
    cases.map((pair) => pair[1]),
    'document',
  );
  const times = [];
  let first = 0;
  for (const [i, [question]] of cases.entries()) {
    const start = performance.now();
    const [vector] = await adapter.embed([question], 'query');
    times.push(performance.now() - start);
    const scores = docs.map((doc) => cosineSimilarity(vector, doc));
    if (scores.indexOf(Math.max(...scores)) === i) first++;
  }
  times.sort((a, b) => a - b);
  const median =
    (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2;
  console.log(
    adapter.model,
    `${first}/${cases.length} first matches`,
    `${median.toFixed(1)} ms median warm query`,
  );
  if (first !== correct) console.warn('This differs from the reference run shown in Settings.');
}
