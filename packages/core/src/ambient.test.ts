import { describe, expect, it } from 'vitest';
import {
  captureDirective,
  MCP_INSTRUCTIONS,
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
