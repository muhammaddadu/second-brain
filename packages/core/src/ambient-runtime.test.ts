import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type AmbientDeps,
  decideHookOutcome,
  findVaultRoot,
  resolveHookVault,
} from './ambient-runtime.js';
import type { HookEvent } from './hooks.js';
import { BRAIN_DIR, RULES_FILE, VAULT_MARKER_FILE } from './paths.js';

/** An in-memory filesystem: absolute path → contents. Anything absent reads as null. */
function fakeDeps(files: Record<string, string>): AmbientDeps {
  return {
    memoryEnabled: async () => false,
    readText: async (p) => files[p] ?? null,
    // The tail of a small fixture is the whole fixture; readTailOrNull's windowing is tested directly.
    readTail: async (p) => files[p] ?? null,
  };
}

const VAULT = '/vault';
const marker = join(VAULT, BRAIN_DIR, VAULT_MARKER_FILE);
const rulesPath = join(VAULT, RULES_FILE);
const TRANSCRIPT = '/tmp/t.jsonl';

/** A transcript where the owner directed work that touched a file — worth capturing. */
const REAL_WORK = [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'add the hook adapter' } }),
  JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', input: { file_path: 'hooks.ts' } }],
    },
  }),
].join('\n');

const event = (over: Partial<HookEvent> = {}): HookEvent => ({
  kind: 'stop',
  client: 'claude-code',
  cwd: VAULT,
  ...over,
});

describe('findVaultRoot', () => {
  it('finds the vault from a nested subdirectory', async () => {
    const deps = fakeDeps({ [marker]: '{}' });
    expect(await findVaultRoot('/vault/Projects/alpha', deps)).toBe(VAULT);
  });

  it('returns null when no ancestor is a vault, without looping forever', async () => {
    expect(await findVaultRoot('/somewhere/else', fakeDeps({}))).toBeNull();
  });
});

describe('resolveHookVault', () => {
  it('prefers an explicit override over the reported cwd', async () => {
    const deps = fakeDeps({ [marker]: '{}' });
    expect(await resolveHookVault(event({ cwd: '/elsewhere' }), '/override', deps)).toBe(
      resolve('/override'),
    );
  });

  it('returns null when the event has no cwd and there is no override', async () => {
    expect(await resolveHookVault(event({ cwd: undefined }), undefined, fakeDeps({}))).toBeNull();
  });
});

describe('decideHookOutcome — silence by default', () => {
  it('emits nothing when there is no vault', async () => {
    const outcome = await decideHookOutcome(event(), null, fakeDeps({}));
    expect(outcome.effect).toBe('none');
  });

  it('emits nothing on stop when the client supplied no transcript path', async () => {
    const deps = fakeDeps({ [marker]: '{}' });
    const outcome = await decideHookOutcome(event({ transcriptPath: undefined }), VAULT, deps);
    expect(outcome.effect).toBe('none');
  });

  it('emits nothing when the transcript file is missing', async () => {
    const deps = fakeDeps({ [marker]: '{}' });
    const outcome = await decideHookOutcome(event({ transcriptPath: '/gone.jsonl' }), VAULT, deps);
    expect(outcome.effect).toBe('none');
  });

  it('emits nothing on session-end — capture already happened at stop', async () => {
    const deps = fakeDeps({ [marker]: '{}' });
    expect((await decideHookOutcome(event({ kind: 'session-end' }), VAULT, deps)).effect).toBe(
      'none',
    );
  });

  it('emits nothing on user-prompt here — recall needs the index, handled elsewhere', async () => {
    const deps = fakeDeps({ [marker]: '{}' });
    expect((await decideHookOutcome(event({ kind: 'user-prompt' }), VAULT, deps)).effect).toBe(
      'none',
    );
  });
});

describe('decideHookOutcome — session start', () => {
  it('injects the standing policy plus the owner rules', async () => {
    const deps = fakeDeps({ [marker]: '{}', [rulesPath]: '- Journal goes in Journal/' });
    const outcome = await decideHookOutcome(event({ kind: 'session-start' }), VAULT, deps);
    expect(outcome.effect).toBe('inject');
    if (outcome.effect !== 'inject') return;
    expect(outcome.context).toContain('Journal goes in Journal/');
  });

  it('still injects a bounded policy when the vault has no rules file', async () => {
    const deps = fakeDeps({ [marker]: '{}' });
    const outcome = await decideHookOutcome(event({ kind: 'session-start' }), VAULT, deps);
    expect(outcome.effect).toBe('inject');
  });
});

describe('decideHookOutcome — capture at stop', () => {
  it('blocks with a directive carrying the vault rules and the session skeleton', async () => {
    const deps = fakeDeps({
      [marker]: '{}',
      [rulesPath]: '- Never capture credentials.',
      [TRANSCRIPT]: REAL_WORK,
    });
    const outcome = await decideHookOutcome(event({ transcriptPath: TRANSCRIPT }), VAULT, deps);
    expect(outcome.effect).toBe('block');
    if (outcome.effect !== 'block') return;
    expect(outcome.reason).toContain('Never capture credentials.');
    expect(outcome.reason).toContain('add the hook adapter');
    expect(outcome.reason).toContain('hooks.ts');
  });

  it('does not block a session that established nothing', async () => {
    // The "nothing happened" gate: conversation with no work must not tax the owner's stop.
    const chatOnly = JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } });
    const deps = fakeDeps({ [marker]: '{}', [TRANSCRIPT]: chatOnly });
    const outcome = await decideHookOutcome(event({ transcriptPath: TRANSCRIPT }), VAULT, deps);
    expect(outcome.effect).toBe('none');
  });

  it('reads rules at decision time, so editing RULES.md needs no rebuild or restart', async () => {
    const files: Record<string, string> = {
      [marker]: '{}',
      [rulesPath]: '- First policy.',
      [TRANSCRIPT]: REAL_WORK,
    };
    const deps = fakeDeps(files);
    const first = await decideHookOutcome(event({ transcriptPath: TRANSCRIPT }), VAULT, deps);
    files[rulesPath] = '- Second policy.';
    const second = await decideHookOutcome(event({ transcriptPath: TRANSCRIPT }), VAULT, deps);
    if (first.effect !== 'block' || second.effect !== 'block') throw new Error('expected blocks');
    expect(first.reason).toContain('First policy.');
    expect(second.reason).toContain('Second policy.');
  });
});

/**
 * The hook path's startup cost is a design constraint, not a nicety (ADR 0014 driver 6): a handler
 * that initialises SQLite runs on every hook invocation and is unusable. Asserted statically by
 * walking the real import graph, so the guarantee cannot rot behind a convenience import.
 */
describe('load cost guard', () => {
  const SRC = import.meta.dirname;
  /**
   * Modules whose presence in the closure means the hook path got expensive. Local modules appear as
   * their resolved `.ts` filename, not as the `./x.js` specifier — writing them the specifier way
   * made two of these guards silently unmatchable, which the meta-test below caught.
   */
  const FORBIDDEN = [
    'node:sqlite',
    'node-sqlite3-wasm',
    '@blocknote/server-util',
    'search.ts',
    'vault.ts',
  ];

  async function importClosure(entry: string): Promise<Set<string>> {
    const seen = new Set<string>();
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.pop();
      if (!file || seen.has(file)) continue;
      seen.add(file);
      const source = await readFile(join(SRC, file), 'utf8');
      // Every module specifier: `… from '<spec>'` (single- or multi-line import/export blocks),
      // bare side-effect `import '<spec>'`, and dynamic `import('<spec>')`. Matching `from` anywhere
      // rather than anchoring to line starts is what makes multi-line `export { … } from '…'` visible
      // — anchoring missed those, which is what the meta-test below caught.
      const specifiers = [
        ...source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g),
        ...source.matchAll(/\bimport\s*\(?\s*['"]([^'"]+)['"]/g),
        // `node-sqlite3-wasm` is reached through a `createRequire` CJS require inside a function, not
        // a static import (ADR 0006), so a walker that only follows ESM specifiers cannot see the
        // single most expensive dependency in the package.
        ...source.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]/g),
      ];
      for (const match of specifiers) {
        const spec = match[1];
        if (!spec) continue;
        // Resolve each import relative to its own module, including nested core directories.
        if (spec.startsWith('./') || spec.startsWith('../')) {
          queue.push(join(dirname(file), spec.replace(/\.js$/, '.ts')));
        } else seen.add(spec);
      }
    }
    return seen;
  }

  it('the ambient runtime closure pulls in neither SQLite nor the BlockNote converter', async () => {
    const closure = await importClosure('ambient-runtime.ts');
    for (const forbidden of FORBIDDEN) {
      expect(closure.has(forbidden), `${forbidden} reachable from ambient-runtime.ts`).toBe(false);
    }
  });

  it('proves the guard works by finding SQLite from the barrel it is meant to avoid', async () => {
    // A guard that can never fail is not a guard; this pins that the walker really resolves deps and
    // that every FORBIDDEN entry is spelled the way the walker records it.
    const closure = await importClosure('index.ts');
    for (const forbidden of FORBIDDEN) {
      expect(closure.has(forbidden), `walker never records ${forbidden} — guard is vacuous`).toBe(
        true,
      );
    }
  });
});
