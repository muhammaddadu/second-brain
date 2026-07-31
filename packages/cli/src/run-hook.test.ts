/**
 * E13 acceptance for the hook surface: real client payloads on stdin, a real temp-dir vault on disk,
 * asserting on the JSON the client would receive. Payload shapes are the documented Claude Code
 * common fields (official `plugin-dev` `hook-development` skill) — a drift in what we read fails here.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initVault, openVault, writeRules } from '@brain/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type HookIo, runHook } from './run-hook.js';

let root: string;
let transcript: string;

/** A session where the owner directed work that touched a file — worth capturing. */
const REAL_WORK = [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'wire up the stop hook' } }),
  JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'run-hook.ts' } }],
    },
  }),
].join('\n');

/** Run the hook and capture what it wrote to each stream. */
async function invoke(
  argv: string[],
  payload: Record<string, unknown>,
  env: NodeJS.ProcessEnv = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const io: HookIo = {
    env,
    stdin: JSON.stringify(payload),
    out: (t) => {
      stdout += t;
    },
    err: (l) => {
      stderr += `${l}\n`;
    },
  };
  const code = await runHook(argv, io);
  return { code, stdout, stderr };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'brain-hook-'));
  await initVault(root);
  await writeRules(
    openVault(root),
    '# Rules\n\n- Decisions go in Decisions/.\n- Never capture secrets.\n',
  );
  transcript = join(root, 'session.jsonl');
  await writeFile(transcript, REAL_WORK, 'utf8');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('session start', () => {
  it('injects the vault policy and the owner rules as additionalContext', async () => {
    const { stdout, code } = await invoke(['session-start', '--client', 'claude-code'], {
      session_id: 's1',
      hook_event_name: 'SessionStart',
      cwd: root,
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(parsed.hookSpecificOutput.additionalContext).toContain('Decisions go in Decisions/.');
  });

  it('finds the vault from a nested subdirectory of it', async () => {
    const nested = join(root, 'Projects', 'alpha');
    await mkdir(nested, { recursive: true });
    const { stdout } = await invoke(['session-start', '--client', 'claude-code'], {
      hook_event_name: 'SessionStart',
      cwd: nested,
    });
    expect(JSON.parse(stdout).hookSpecificOutput.additionalContext).toContain(
      'Never capture secrets.',
    );
  });
});

describe('capture at stop', () => {
  it('blocks the stop with a directive carrying the rules and what the session touched', async () => {
    const { stdout } = await invoke(['stop', '--client', 'claude-code'], {
      session_id: 's1',
      hook_event_name: 'Stop',
      cwd: root,
      transcript_path: transcript,
    });
    const parsed = JSON.parse(stdout);
    expect(parsed.decision).toBe('block');
    expect(parsed.reason).toContain('Decisions go in Decisions/.');
    expect(parsed.reason).toContain('wire up the stop hook');
    expect(parsed.reason).toContain('run-hook.ts');
  });

  it('stays completely silent for a session that established nothing', async () => {
    // The negative half of E13's success criterion: nothing worth capturing adds nothing.
    const quiet = join(root, 'quiet.jsonl');
    await writeFile(
      quiet,
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }),
    );
    const { stdout, stderr } = await invoke(['stop', '--client', 'claude-code'], {
      hook_event_name: 'Stop',
      cwd: root,
      transcript_path: quiet,
    });
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });

  it('stays silent when the session is not in a vault at all', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'not-a-vault-'));
    try {
      const { stdout } = await invoke(['stop', '--client', 'claude-code'], {
        hook_event_name: 'Stop',
        cwd: outside,
        transcript_path: transcript,
      });
      expect(stdout).toBe('');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('takes the vault from BRAIN_VAULT when the client reports an unrelated cwd', async () => {
    const { stdout } = await invoke(
      ['stop', '--client', 'claude-code'],
      { hook_event_name: 'Stop', cwd: '/nowhere', transcript_path: transcript },
      { BRAIN_VAULT: root },
    );
    expect(JSON.parse(stdout).decision).toBe('block');
  });
});

describe('client portability', () => {
  it('captures on Cursor via its own event name and payload spelling', async () => {
    const { stdout } = await invoke(['stop', '--client', 'cursor'], {
      event: 'stop',
      sessionId: 'c1',
      cwd: root,
      transcriptPath: transcript,
    });
    // Same core decision, same {decision, reason} shape Cursor's docs describe.
    expect(JSON.parse(stdout).decision).toBe('block');
    expect(JSON.parse(stdout).reason).toContain('Decisions go in Decisions/.');
  });

  it('declines to guess an injection schema for a client whose shape is unverified', async () => {
    // Cursor's prompt-injection path is reported to discard modifications; claiming support would be
    // a hook that looks installed and never steers (ADR 0014 → Consequences).
    const { stdout } = await invoke(['session-start', '--client', 'cursor'], {
      event: 'beforeSubmitPrompt',
      cwd: root,
    });
    expect(stdout).toBe('');
  });

  it('works for Codex from the subcommand alone, since its payload names no event', async () => {
    const { stdout } = await invoke(['stop', '--client', 'codex'], {
      session_id: 'x',
      cwd: root,
      transcript_path: transcript,
    });
    expect(JSON.parse(stdout).decision).toBe('block');
  });
});

describe('never breaks a session', () => {
  it('exits 0 and prints nothing on stdout for malformed stdin', async () => {
    let stdout = '';
    const code = await runHook(['stop', '--client', 'claude-code'], {
      env: {},
      stdin: '{ not json',
      out: (t) => {
        stdout += t;
      },
      err: () => {},
    });
    expect(code).toBe(0);
    expect(stdout).toBe('');
  });

  it('reports an unknown event on stderr, exits 0, and prints nothing on stdout', async () => {
    const { code, stdout, stderr } = await invoke(['PreCompact', '--client', 'claude-code'], {});
    expect(code).toBe(0);
    expect(stdout).toBe('');
    expect(stderr).toContain('unknown event');
  });

  it('reports a missing or bogus --client without failing', async () => {
    for (const argv of [['stop'], ['stop', '--client', 'emacs']]) {
      const { code, stdout, stderr } = await invoke(argv, { cwd: root });
      expect(code).toBe(0);
      expect(stdout).toBe('');
      expect(stderr).toContain('--client must be one of');
    }
  });

  it('prints usage for --help on stderr, keeping stdout clean for hook responses', async () => {
    const { stdout, stderr } = await invoke(['--help'], {});
    expect(stdout).toBe('');
    expect(stderr).toContain('brain-hook');
  });

  it('accepts --flag=value spelling', async () => {
    const { stdout } = await invoke(['stop', '--client=claude-code', `--vault=${root}`], {
      hook_event_name: 'Stop',
      cwd: '/nowhere',
      transcript_path: transcript,
    });
    expect(JSON.parse(stdout).decision).toBe('block');
  });
});
