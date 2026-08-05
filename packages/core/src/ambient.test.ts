import { describe, expect, it } from 'vitest';
import {
  captureDirective,
  MCP_INSTRUCTIONS,
  promptSearchTerms,
  type RecallNote,
  recallContext,
  recallQueries,
  rulesSection,
  sessionStartContext,
} from './ambient.js';
import { AGENT_GUIDE_FILE, RULES_FILE } from './paths.js';

const RULES =
  '# Rules\n\n- Daily summaries go in Journal/YYYY-MM-DD.\n- Never capture credentials.';

describe('MCP_INSTRUCTIONS', () => {
  it('names the files an agent must read before writing', () => {
    expect(MCP_INSTRUCTIONS).toContain(RULES_FILE);
    expect(MCP_INSTRUCTIONS).toContain(AGENT_GUIDE_FILE);
  });

  it('tells the agent to search before assuming and to file what it learns', () => {
    expect(MCP_INSTRUCTIONS).toMatch(/search/i);
    expect(MCP_INSTRUCTIONS).toMatch(/before you write|read the rules/i);
  });

  it('states the negative half — not everything is a note', () => {
    // Without this the instructions optimise for volume, which is the failure mode E13 fears most.
    expect(MCP_INSTRUCTIONS).toMatch(/do not capture everything/i);
  });

  it('stays small enough to spend on every session', () => {
    expect(MCP_INSTRUCTIONS.length).toBeLessThan(2000);
  });
});

describe('rulesSection', () => {
  it('includes the owner rules verbatim', () => {
    const section = rulesSection(RULES);
    expect(section).toContain('Daily summaries go in Journal/YYYY-MM-DD.');
    expect(section).toContain('Never capture credentials.');
  });

  it('falls back to a stated default policy when the vault has no rules', () => {
    // A vault with no RULES.md must still get a policy — silence would mean unbounded capture.
    for (const empty of ['', '   \n  ']) {
      const section = rulesSection(empty);
      expect(section).toContain(`no ${RULES_FILE} yet`);
      expect(section.length).toBeGreaterThan(0);
    }
  });
});

describe('sessionStartContext', () => {
  it('carries both the standing policy and the owner rules', () => {
    const context = sessionStartContext(RULES);
    expect(context).toContain(MCP_INSTRUCTIONS);
    expect(context).toContain('Never capture credentials.');
  });
});

describe('promptSearchTerms / recallQueries', () => {
  const PROMPT = 'why did we avoid a background distiller for capture?';

  it('drops stopwords and punctuation, keeping the distinctive terms', () => {
    const terms = promptSearchTerms(PROMPT);
    expect(terms).toContain('background');
    expect(terms).toContain('distiller');
    for (const stop of ['why', 'did', 'for']) expect(terms).not.toContain(stop);
  });

  it('orders most-distinctive first and caps the count', () => {
    const terms = promptSearchTerms(PROMPT);
    expect(terms.length).toBeLessThanOrEqual(4);
    expect(terms[0]?.length).toBeGreaterThanOrEqual(terms[terms.length - 1]?.length ?? 0);
  });

  it('produces progressively wider queries, strictest first', () => {
    // The index ANDs terms, so a 4-term query is a narrow filter. Relaxing is what makes a
    // whole-sentence prompt retrievable at all.
    const queries = recallQueries(PROMPT);
    expect(queries.length).toBeGreaterThan(1);
    const widths = queries.map((q) => q.split(' ').length);
    expect(widths).toEqual([...widths].sort((a, b) => b - a));
    expect(widths[widths.length - 1]).toBe(1);
  });

  it('yields no queries for a prompt made entirely of stopwords', () => {
    expect(recallQueries('why did we do that')).toEqual([]);
  });

  it('is deterministic', () => {
    expect(recallQueries(PROMPT)).toEqual(recallQueries(PROMPT));
  });
});

describe('recallContext', () => {
  const note = (n: number, chars = 40): RecallNote => ({
    path: `Notes/n${n}.md`,
    title: `Note ${n}`,
    excerpt: 'x'.repeat(chars),
  });

  it('renders retrieved notes with their titles and paths', () => {
    const context = recallContext([
      { path: 'D/hooks.md', title: 'Hooks', excerpt: 'we chose hooks' },
    ]);
    expect(context).toContain('Hooks');
    expect(context).toContain('D/hooks.md');
    expect(context).toContain('we chose hooks');
  });

  it('returns null when nothing was retrieved, so nothing is injected', () => {
    expect(recallContext([])).toBeNull();
  });

  it('caps the number of notes', () => {
    const context = recallContext(
      [1, 2, 3, 4, 5, 6].map((n) => note(n)),
      {
        maxNotes: 2,
        maxChars: 10_000,
      },
    );
    expect(context).toContain('Note 1');
    expect(context).toContain('Note 2');
    expect(context).not.toContain('Note 3');
  });

  it('drops an over-budget note whole rather than truncating it mid-note', () => {
    // Half a note is worse than none: the agent cannot tell it is reading a fragment.
    const context = recallContext([note(1, 5000), note(2, 20)], { maxNotes: 4, maxChars: 900 });
    expect(context).not.toContain('Note 1');
    expect(context).toContain('Note 2');
  });

  it('returns null when every hit is over budget, rather than injecting a header alone', () => {
    expect(recallContext([note(1, 5000)], { maxNotes: 4, maxChars: 500 })).toBeNull();
  });

  it('tells the agent the notes were retrieved automatically and may be irrelevant', () => {
    // Without this the agent treats every hit as deliberately supplied and forces it into the answer.
    expect(recallContext([note(1)])).toMatch(/retrieved automatically/i);
  });

  it('flattens whitespace so an injected excerpt cannot break the surrounding structure', () => {
    const context = recallContext([{ path: 'a.md', title: 'A', excerpt: 'one\n\n\ttwo' }]);
    expect(context).toContain('one two');
  });
});

describe('captureDirective', () => {
  const skeleton = 'Files touched:\n- packages/core/src/search.ts';

  it('embeds the owner rules and the session skeleton', () => {
    const directive = captureDirective(RULES, skeleton);
    expect(directive).toContain('Daily summaries go in Journal/YYYY-MM-DD.');
    expect(directive).toContain('packages/core/src/search.ts');
  });

  it('tells the agent to update an existing note before creating one', () => {
    // Duplicate-note sprawl is the main way auto-filing degrades a vault.
    expect(captureDirective(RULES, skeleton)).toMatch(
      /update that note.*create one only if none/is,
    );
  });

  it('marks the skeleton as reference material, not note content', () => {
    expect(captureDirective(RULES, skeleton)).toMatch(/do not file this verbatim/i);
  });

  it('makes capturing nothing an explicitly valid outcome', () => {
    // Without this the agent invents something to file rather than returning empty-handed.
    expect(captureDirective(RULES, skeleton)).toMatch(/capturing nothing is a valid outcome/i);
  });

  it('works with no rules, using the fallback policy', () => {
    expect(captureDirective('', skeleton)).toContain(`no ${RULES_FILE} yet`);
  });
});
