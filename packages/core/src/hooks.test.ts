import { describe, expect, it } from 'vitest';
import {
  type HookEvent,
  parseHookPayload,
  parseHookStdin,
  renderHookResponse,
  supportsInjection,
} from './hooks.js';

/**
 * The documented common fields on every Claude Code hook payload (official `plugin-dev`
 * `hook-development` skill). Used as the fixture so a change in what we read fails here.
 */
const CLAUDE_CODE_COMMON = {
  session_id: 'abc123',
  transcript_path: '/tmp/session.jsonl',
  cwd: '/Users/me/vault',
  permission_mode: 'ask',
};

describe('parseHookPayload — Claude Code', () => {
  it('maps each documented event name onto our kind', () => {
    const cases: Array<[string, string]> = [
      ['SessionStart', 'session-start'],
      ['UserPromptSubmit', 'user-prompt'],
      ['Stop', 'stop'],
      ['SessionEnd', 'session-end'],
    ];
    for (const [name, kind] of cases) {
      const event = parseHookPayload('claude-code', {
        ...CLAUDE_CODE_COMMON,
        hook_event_name: name,
      });
      expect(event?.kind).toBe(kind);
    }
  });

  it('reads the common fields, including transcript_path on a non-terminal event', () => {
    // transcript_path is common to *every* event, not only session-ending ones.
    const event = parseHookPayload('claude-code', {
      ...CLAUDE_CODE_COMMON,
      hook_event_name: 'UserPromptSubmit',
      user_prompt: 'what did we decide about hooks?',
    });
    expect(event).toMatchObject({
      kind: 'user-prompt',
      client: 'claude-code',
      sessionId: 'abc123',
      cwd: '/Users/me/vault',
      transcriptPath: '/tmp/session.jsonl',
      userPrompt: 'what did we decide about hooks?',
    });
  });

  it('returns null for an event name we do not handle', () => {
    const event = parseHookPayload('claude-code', {
      ...CLAUDE_CODE_COMMON,
      hook_event_name: 'PreCompact',
    });
    expect(event).toBeNull();
  });
});

describe('parseHookPayload — Cursor', () => {
  it('maps Cursor event names onto the same kinds', () => {
    expect(parseHookPayload('cursor', { event: 'stop', sessionId: 's1' })?.kind).toBe('stop');
    expect(parseHookPayload('cursor', { event: 'beforeSubmitPrompt' })?.kind).toBe('user-prompt');
  });
});

describe('parseHookPayload — resilience', () => {
  it('never throws and returns null for anything unusable', () => {
    for (const bad of [null, undefined, 42, 'text', [], {}]) {
      expect(() => parseHookPayload('claude-code', bad)).not.toThrow();
      expect(parseHookPayload('claude-code', bad)).toBeNull();
    }
  });

  it('falls back to the caller-supplied kind when the payload does not name its event', () => {
    // Codex has no verified event table; the entrypoint knows which subcommand it is, so the hint
    // is what lets an unverified client work at all.
    const event = parseHookPayload('codex', { session_id: 'x' }, 'stop');
    expect(event?.kind).toBe('stop');
    expect(event?.client).toBe('codex');
  });

  it('prefers the payload event name over the hint when both are present', () => {
    const event = parseHookPayload(
      'claude-code',
      { ...CLAUDE_CODE_COMMON, hook_event_name: 'SessionStart' },
      'stop',
    );
    expect(event?.kind).toBe('session-start');
  });

  it('omits absent fields rather than inventing empty strings', () => {
    const event = parseHookPayload('claude-code', { hook_event_name: 'Stop' });
    expect(event?.sessionId).toBeUndefined();
    expect(event?.transcriptPath).toBeUndefined();
  });
});

describe('parseHookStdin', () => {
  it('parses a JSON line from stdin', () => {
    const raw = JSON.stringify({ ...CLAUDE_CODE_COMMON, hook_event_name: 'Stop' });
    expect(parseHookStdin('claude-code', raw)?.kind).toBe('stop');
  });

  it('treats malformed JSON as "not for us" rather than an error', () => {
    expect(parseHookStdin('claude-code', '{ broken')).toBeNull();
    expect(parseHookStdin('claude-code', '')).toBeNull();
  });
});

describe('renderHookResponse', () => {
  const event = (kind: HookEvent['kind'], client: HookEvent['client'] = 'claude-code'): HookEvent =>
    ({ kind, client }) as HookEvent;

  it('prints nothing for the none outcome, leaving client defaults intact', () => {
    expect(renderHookResponse(event('stop'), { effect: 'none' })).toBeNull();
  });

  it('injects context via hookSpecificOutput.additionalContext on Claude Code', () => {
    const json = renderHookResponse(event('session-start'), {
      effect: 'inject',
      context: 'vault policy',
    });
    expect(JSON.parse(json ?? '')).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: 'vault policy',
      },
    });
  });

  it('uses the UserPromptSubmit event name when injecting at prompt time', () => {
    const json = renderHookResponse(event('user-prompt'), { effect: 'inject', context: 'notes' });
    expect(JSON.parse(json ?? '').hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
  });

  it('blocks a stop with a reason, the shape every supported client surfaces back', () => {
    const json = renderHookResponse(event('stop'), { effect: 'block', reason: 'file your notes' });
    expect(JSON.parse(json ?? '')).toEqual({ decision: 'block', reason: 'file your notes' });
  });

  it('declines to guess an injection schema for an unverified client', () => {
    // A wrong guess is indistinguishable from a working hook that never steers, which is the exact
    // silent failure ADR 0014 calls out. Emitting nothing is honest; emitting a guess is not.
    expect(
      renderHookResponse(event('user-prompt', 'cursor'), { effect: 'inject', context: 'x' }),
    ).toBeNull();
    expect(supportsInjection('cursor')).toBe(false);
    expect(supportsInjection('claude-code')).toBe(true);
  });

  it('still blocks on an unverified client, since {decision, reason} is documented for Cursor', () => {
    const json = renderHookResponse(event('stop', 'cursor'), {
      effect: 'block',
      reason: 'capture',
    });
    expect(JSON.parse(json ?? '').decision).toBe('block');
  });

  it('never injects on a kind that has no injection point', () => {
    expect(renderHookResponse(event('stop'), { effect: 'inject', context: 'x' })).toBeNull();
  });
});
