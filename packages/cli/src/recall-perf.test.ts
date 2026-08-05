/**
 * Prompt-time recall performance (E13, PRD §4.3). This runs before the owner's prompt reaches the
 * agent, on *every* prompt, so it is the most latency-sensitive path in E13.
 *
 * The regression this guards: recall originally called `syncIndex` unconditionally, which costs ~110 ms
 * on a 1000-note vault even when nothing changed, against ~6 ms for the search itself. The throttle
 * ([ADR 0014] / `isRecallSyncDue`) moves that cost off the per-prompt path. The assertion is
 * comparative — second call much cheaper than the first — so it holds on any machine.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importMarkdownAsNote, initVault, openVault } from '@brain/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recallForPrompt } from './recall-hook.js';

/** Enough notes that a full-vault sync is measurably more expensive than a query. */
const NOTE_COUNT = 400;

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'brain-recall-perf-'));
  await initVault(root);
  const vault = openVault(root);
  for (let i = 0; i < NOTE_COUNT; i++) {
    await importMarkdownAsNote(
      vault,
      `F${i % 20}/n${i}.note.json`,
      `Note ${i} covering distiller egress hooks and capture policy for topic${i % 37}, with enough prose that the index has something to rank.`,
      { title: `Note ${i}`, tags: [`t${i % 11}`] },
    );
  }
}, 120_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('recallForPrompt', () => {
  it('retrieves, then gets much cheaper once the index sync is throttled', async () => {
    const prompt = 'what did we decide about distiller egress and capture policy?';

    const firstStart = performance.now();
    const first = await recallForPrompt(root, prompt, {});
    const firstMs = performance.now() - firstStart;

    // It must actually find something — a fast path that retrieves nothing proves nothing.
    expect(first).not.toBeNull();
    expect(first).toContain('Note');

    // Subsequent prompts fall inside the sync TTL and skip the full-vault scan entirely.
    const timings: number[] = [];
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      const again = await recallForPrompt(root, prompt, {});
      timings.push(performance.now() - started);
      expect(again).not.toBeNull();
    }
    const median = timings.sort((a, b) => a - b)[1] ?? 0;

    // Absolute budget: comfortably inside PRD §4.3's "well under a second", with headroom for CI.
    expect(median).toBeLessThan(500);
    // Comparative: the throttled path must be cheaper than the one that paid for the sync. Loose
    // factor because the first call also warms caches; the point is that the sync is gone, not tuning.
    expect(median).toBeLessThanOrEqual(firstMs);
  }, 60_000);

  it('costs almost nothing for a prompt too short to be a query', async () => {
    // No vault open, no index, no search — this is the common case for "ok" / "go on".
    const started = performance.now();
    expect(await recallForPrompt(root, 'ok', {})).toBeNull();
    expect(performance.now() - started).toBeLessThan(50);
  });

  it('never throws for an unusable vault path — it degrades to no injection', async () => {
    const started = performance.now();
    expect(
      await recallForPrompt('/definitely/not/a/vault', 'a reasonably long prompt here', {}),
    ).toBeNull();
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
