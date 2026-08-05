/**
 * Ambient hook performance (E13, PRD §4.3). Every path here runs *inside the owner's session*, so its
 * cost is latency they feel — a capture pass on every stop, a recall on every prompt. The budgets are
 * deliberately loose multiples of measured values so the tests catch regressions in kind (an O(file
 * size) read creeping back, a per-prompt full-vault scan) without failing on a slow CI runner.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  isRecallSyncDue,
  markRecallSynced,
  nodeAmbientDeps,
  readTailOrNull,
  readTextOrNull,
} from './ambient-runtime.js';
import { BRAIN_DIR } from './paths.js';
import { isWorthCapturing, sessionSkeleton } from './transcript.js';

let dir: string;
let bigTranscript: string;

/**
 * A transcript shaped like a real one: mostly enormous `tool_result` entries, with real turns sprinkled
 * through. Measured against a genuine 50 MB / 9.8k-line session; this fixture reproduces the shape
 * (~40 MB) so the guard exercises the same failure mode.
 */
function buildBigTranscript(): string {
  const lines: string[] = [];
  const bulk = 'x'.repeat(200_000);
  for (let i = 0; i < 200; i++) {
    lines.push(
      JSON.stringify({ type: 'user', message: { role: 'user', content: `owner turn ${i}` } }),
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', name: 'Edit', input: { file_path: `src/f${i}.ts` } }],
        },
      }),
      // The dominant cost in a real transcript: a huge tool result this module never reads.
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', content: bulk }] },
      }),
    );
  }
  return lines.join('\n');
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'brain-ambient-perf-'));
  bigTranscript = join(dir, 'big.jsonl');
  await writeFile(bigTranscript, buildBigTranscript(), 'utf8');
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('capture path cost is bounded by the window, not the transcript', () => {
  it('tail-reads a ~40 MB transcript in well under a second', async () => {
    const started = performance.now();
    const tail = await readTailOrNull(bigTranscript, 4_000_000);
    const skeleton = sessionSkeleton(tail ?? '');
    const elapsed = performance.now() - started;

    // Measured ~16 ms for read + parse on a real 50 MB transcript; 400 ms is a regression, not jitter.
    expect(elapsed).toBeLessThan(400);
    // It must still find real work — cheap and useless would be no win at all.
    expect(isWorthCapturing(skeleton)).toBe(true);
    expect(skeleton.files.length).toBeGreaterThan(0);
  });

  it('reads a bounded amount regardless of how large the transcript is', async () => {
    const tail = await readTailOrNull(bigTranscript, 4_000_000);
    expect(tail).not.toBeNull();
    expect((tail ?? '').length).toBeLessThanOrEqual(4_000_000);
  });

  it('is dramatically cheaper than reading the whole file, and that gap is the point', async () => {
    const tailStart = performance.now();
    sessionSkeleton((await readTailOrNull(bigTranscript, 4_000_000)) ?? '');
    const tailMs = performance.now() - tailStart;

    const wholeStart = performance.now();
    sessionSkeleton((await readTextOrNull(bigTranscript)) ?? '');
    const wholeMs = performance.now() - wholeStart;

    // Proves the optimisation is real rather than measuring a fast machine: whole-file must cost
    // meaningfully more. Loose factor so a fast disk cache cannot make this flaky.
    expect(wholeMs).toBeGreaterThan(tailMs * 1.5);
  });

  it('skips oversized lines instead of parsing them', async () => {
    // One 2 MB line, well over MAX_LINE_BYTES' 1 MB, plus one real turn pair.
    const path = join(dir, 'oneline.jsonl');
    await writeFile(
      path,
      [
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'real prompt' } }),
        JSON.stringify({ type: 'x', blob: 'y'.repeat(2_000_000) }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', input: { command: 'pnpm test' } }],
          },
        }),
      ].join('\n'),
      'utf8',
    );
    const started = performance.now();
    const skeleton = sessionSkeleton((await readTailOrNull(path, 4_000_000)) ?? '');
    expect(performance.now() - started).toBeLessThan(200);
    expect(skeleton.prompts).toEqual(['real prompt']);
    expect(skeleton.commands).toEqual(['pnpm test']);
  });

  it('a whole-file read still yields the same shape, so the tail is an optimisation not a rewrite', async () => {
    const small = join(dir, 'small.jsonl');
    const content = [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'small session' } }),
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', input: { file_path: 'a.ts' } }],
        },
      }),
    ].join('\n');
    await writeFile(small, content, 'utf8');
    // Below the window, the tail read returns the file verbatim.
    expect(await readTailOrNull(small, 4_000_000)).toBe(content);
    expect(await nodeAmbientDeps.readTail(small, 4_000_000)).toBe(content);
  });

  it('returns whole records only — never a fragment of the first line in the window', async () => {
    const path = join(dir, 'boundary.jsonl');
    const rows = Array.from({ length: 50 }, (_, i) =>
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: `turn ${i} ${'p'.repeat(500)}` },
      }),
    );
    await writeFile(path, rows.join('\n'), 'utf8');
    // A window that certainly lands mid-record.
    const tail = (await readTailOrNull(path, 3_000)) ?? '';
    for (const line of tail.split('\n').filter(Boolean)) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});

describe('startup cost of the core barrel', () => {
  it("keeps BlockNote out of the barrel's static import graph", async () => {
    // Importing @blocknote/server-util costs ~400 ms and was the single largest cost in every headless
    // invocation — `brain` for a plain read, `brain-mcp` starting up, and prompt-time recall, where it
    // dominated everything else. markdown.ts must reach it via `await import(...)`, never a static
    // import. Checked statically because a timing assertion here would be flaky on CI.
    const source = await readFile(
      join(dirname(new URL(import.meta.url).pathname), 'markdown.ts'),
      'utf8',
    );
    const staticValueImport = /^\s*import\s+\{[^}]*\}\s*from\s*['"]@blocknote\/server-util['"]/m;
    expect(source).not.toMatch(staticValueImport);
    // A type-only import is erased at runtime, so it is allowed — and a dynamic one must be present.
    expect(source).toMatch(/await import\(['"]@blocknote\/server-util['"]\)/);
  });

  it('still converts correctly through the lazily-loaded editor', async () => {
    // The optimisation must not change behaviour: round-trip a heading and a list.
    const { markdownToBlocks, blocksToMarkdown } = await import('./markdown.js');
    const blocks = await markdownToBlocks('# Title\n\n- one\n- two\n');
    expect(Array.isArray(blocks)).toBe(true);
    expect(blocks.length).toBeGreaterThan(0);
    const back = await blocksToMarkdown(blocks);
    expect(back).toContain('Title');
    expect(back).toContain('one');
  });
});

describe('recall sync throttle keeps the per-prompt path cheap', () => {
  let vaultRoot: string;

  beforeAll(async () => {
    vaultRoot = await mkdtemp(join(tmpdir(), 'brain-throttle-'));
    await rm(join(vaultRoot, BRAIN_DIR), { recursive: true, force: true }).catch(() => {});
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(vaultRoot, BRAIN_DIR), { recursive: true });
  });

  afterAll(async () => {
    await rm(vaultRoot, { recursive: true, force: true });
  });

  it('is due on a vault that has never synced', async () => {
    expect(await isRecallSyncDue(vaultRoot, 1_000_000)).toBe(true);
  });

  it('is not due again inside the TTL — this is what removes ~110 ms from every prompt', async () => {
    const now = 1_000_000;
    await markRecallSynced(vaultRoot, now);
    expect(await isRecallSyncDue(vaultRoot, now + 1_000, 60_000)).toBe(false);
    expect(await isRecallSyncDue(vaultRoot, now + 59_000, 60_000)).toBe(false);
  });

  it('is due again once the TTL has elapsed, so a new note becomes recallable', async () => {
    const now = 2_000_000;
    await markRecallSynced(vaultRoot, now);
    expect(await isRecallSyncDue(vaultRoot, now + 60_000, 60_000)).toBe(true);
  });

  it('fails toward syncing when the marker is malformed — slow beats wrong', async () => {
    for (const junk of ['not json', '{}', '{"syncedAt":"soon"}', '{"syncedAt":null}']) {
      await writeFile(join(vaultRoot, BRAIN_DIR, 'recall-sync.json'), junk, 'utf8');
      expect(await isRecallSyncDue(vaultRoot, 3_000_000), junk).toBe(true);
    }
  });

  it('recovers from a marker written in the future rather than never syncing again', async () => {
    // A clock change must not wedge recall permanently stale.
    await markRecallSynced(vaultRoot, 9_000_000);
    expect(await isRecallSyncDue(vaultRoot, 1_000)).toBe(true);
  });
});
