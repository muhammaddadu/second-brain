import { describe, expect, it } from 'vitest';
import { matchingNotes } from './ambient.js';
import { CONTEXT_CLIENTS, contextPlan } from './hook-install.js';
import { parseHookPayload, renderHookResponse } from './hooks.js';

describe('context connections', () => {
  for (const client of CONTEXT_CLIENTS) {
    it(`round trips ${client} with the expected event shape`, () => {
      const existing = {
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'keep' }] }] },
        other: 1,
      };
      const event = client === 'gemini' ? 'BeforeAgent' : 'UserPromptSubmit';
      const first = contextPlan(client, JSON.stringify(existing), '/vault full', 'runner', 'most');
      expect(JSON.parse(first.contents).hooks[event]).toHaveLength(1);
      const second = contextPlan(client, first.contents, '/vault full', 'runner', 'most');
      expect(second.mode).toBe('most');
      expect(second.contents).toBe(first.contents);
      expect(() => contextPlan(client, first.contents, '/other', 'runner', 'most')).toThrow(
        'different vault',
      );
      const remove = contextPlan(client, first.contents, '/vault full', 'runner', null);
      expect(JSON.parse(remove.contents)).toEqual(existing);
      const payload = parseHookPayload(client, {
        hook_event_name: event,
        prompt: 'where did we leave off?',
      });
      if (!payload) throw new Error('Expected hook');
      expect(payload.kind).toBe('user-prompt');
      const response = renderHookResponse(payload, { effect: 'inject', context: 'abc' });
      expect(JSON.parse(response ?? '').hookSpecificOutput.additionalContext).toBe('abc');
    });
  }
  it('leaves invalid settings alone and avoids stop loops', () => {
    for (const text of ['null', '[]', '{"hooks":[]}', '{"hooks":{"SessionStart":{}}}', 'invalid']) {
      expect(() => contextPlan('codex', text, '/vault', 'runner', 'rules')).toThrow();
    }
    expect(
      parseHookPayload('claude-code', { hook_event_name: 'Stop', stop_hook_active: true }),
    ).toBeNull();
  });
  it('scores the words in the supplied excerpt, never similarity rank alone', () => {
    const note = { path: 'a.md', title: 'sqlite', excerpt: 'index migration' };
    const prompt = 'sqlite index migration rollback';
    expect(matchingNotes(prompt, [note], 75)[0]?.termMatch).toBe('3/4 key terms');
    expect(matchingNotes(prompt, [note], 100)).toEqual([]);
    expect(matchingNotes('sqlite release', [note], 50)).toEqual([]);
    expect(matchingNotes(prompt, [note], Number.NaN)).toEqual([]);
  });
});
