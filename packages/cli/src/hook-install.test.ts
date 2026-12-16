import { HOOK_INSTALL_TARGETS, planHookInstall } from '@brain/core/hook-install';
import { describe, expect, it } from 'vitest';

const HOME = '/home/me';

/** Parse a plan's merged config so assertions read against structure, not string matching. */
function hooksOf(contents: string): Record<string, Array<{ hooks: Array<{ command: string }> }>> {
  return JSON.parse(contents).hooks;
}

describe('planHookInstall — Claude Code', () => {
  it('wires session-start, user-prompt, and stop into a fresh config', () => {
    const plan = planHookInstall('claude-code', null, '/vault', HOME);
    if (!plan) throw new Error('expected a plan');
    expect(plan.changed).toBe(true);
    expect(plan.configPath).toBe('/home/me/.claude/settings.json');
    const hooks = hooksOf(plan.contents);
    expect(Object.keys(hooks).sort()).toEqual(['SessionStart', 'Stop', 'UserPromptSubmit']);
    expect(hooks.Stop?.[0]?.hooks[0]?.command).toBe(
      'brain-hook stop --client claude-code --vault /vault',
    );
  });

  it('omits --vault when none was given, so discovery from cwd is used', () => {
    const plan = planHookInstall('claude-code', null, undefined, HOME);
    expect(hooksOf(plan?.contents ?? '{}').Stop?.[0]?.hooks[0]?.command).toBe(
      'brain-hook stop --client claude-code',
    );
  });

  it('is idempotent — re-running against its own output changes nothing', () => {
    const first = planHookInstall('claude-code', null, '/vault', HOME);
    const second = planHookInstall('claude-code', first?.contents ?? null, '/vault', HOME);
    expect(second?.changed).toBe(false);
    expect(second?.summary.join(' ')).toContain('already installed');
  });

  it("preserves other tools' hooks instead of replacing them", () => {
    // The owner's other hooks are not ours to remove.
    const existing = JSON.stringify({
      hooks: {
        Stop: [{ matcher: '*', hooks: [{ type: 'command', command: 'some-other-tool' }] }],
        PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'linter' }] }],
      },
      otherSetting: 'keep me',
    });
    const plan = planHookInstall('claude-code', existing, undefined, HOME);
    const config = JSON.parse(plan?.contents ?? '{}');
    expect(config.otherSetting).toBe('keep me');
    expect(config.hooks.PreToolUse[0].hooks[0].command).toBe('linter');
    const stopCommands = config.hooks.Stop.flatMap((m: { hooks: Array<{ command: string }> }) =>
      m.hooks.map((h) => h.command),
    );
    expect(stopCommands).toContain('some-other-tool');
    expect(stopCommands).toContain('brain-hook stop --client claude-code');
  });

  it('says a restart is required, since hooks load at session start', () => {
    // Without this a correct install reads as broken (ADR 0014 → Consequences).
    expect(planHookInstall('claude-code', null, undefined, HOME)?.summary.join(' ')).toMatch(
      /restart the client/i,
    );
  });
});

describe('planHookInstall — safety', () => {
  it('refuses to rewrite a config it cannot parse', () => {
    // Rewriting unparseable JSON would destroy the owner's settings.
    const plan = planHookInstall('claude-code', '{ this is not json', undefined, HOME);
    expect(plan?.changed).toBe(false);
    expect(plan?.contents).toBe('{ this is not json');
    expect(plan?.summary.join(' ')).toMatch(/not valid JSON/i);
  });

  it('treats a whitespace-only config as empty rather than unparseable', () => {
    expect(planHookInstall('claude-code', '   \n', undefined, HOME)?.changed).toBe(true);
  });

  it('installs Codex context without a stop hook and handles spaces in paths', () => {
    const plan = planHookInstall('codex', null, '/my vault', HOME);
    expect(plan?.configPath).toBe('/home/me/.codex/hooks.json');
    expect(Object.keys(hooksOf(plan?.contents ?? '{}'))).toEqual([
      'SessionStart',
      'UserPromptSubmit',
    ]);
    expect(planHookInstall('codex', plan?.contents ?? null, '/my vault', HOME)?.changed).toBe(
      false,
    );
    expect(HOOK_INSTALL_TARGETS.gemini?.events['user-prompt']).toBe('BeforeAgent');
  });
});

describe('planHookInstall — Cursor', () => {
  it('wires capture only, and says so', () => {
    const plan = planHookInstall('cursor', null, undefined, HOME);
    if (!plan) throw new Error('expected a plan');
    expect(plan.configPath).toBe('/home/me/.cursor/hooks.json');
    expect(Object.keys(hooksOf(plan.contents))).toEqual(['stop']);
    expect(plan.summary.join(' ')).toMatch(/capture only/i);
  });
});
