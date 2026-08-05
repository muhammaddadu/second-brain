/**
 * Hook installation (E13 slice 5, [ADR 0014]) — write the wiring that makes a client call
 * `brain-hook` at the right lifecycle moments.
 *
 * This is the only part of E13 that edits files the owner did not ask us to touch (their *client's*
 * config, not their vault), so it is built to be inspectable and idempotent:
 *  - {@link planHookInstall} is **pure**: it takes the current config text and returns the merged
 *    result plus what changed. Nothing is written by computing a plan.
 *  - Applying is a separate, explicit step, and `--dry-run` prints the plan without writing.
 *  - Re-running is a no-op — the plan reports `changed: false` and the caller skips the write.
 *
 * Hooks load at session start, so a fresh install has no effect until the client restarts. The plan
 * says so, because otherwise a correct install reads as broken ([ADR 0014] → Consequences).
 *
 * [ADR 0014]: ../../../docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { HookClient, HookEventKind } from '@brain/core/hooks';

/** Where a client keeps hook config, and which of its event names we wire. */
export interface HookInstallTarget {
  /** Path to the config file, relative to the home directory. */
  configPath: string;
  /** Our event kind → the client's event name, for the events this client supports. */
  events: Partial<Record<HookEventKind, string>>;
}

/**
 * Per-client install targets. Only clients whose config shape is known appear here; a client absent
 * from this table cannot be installed automatically, and the command says so rather than writing a
 * guess into the owner's config.
 */
export const HOOK_INSTALL_TARGETS: Partial<Record<HookClient, HookInstallTarget>> = {
  'claude-code': {
    configPath: join('.claude', 'settings.json'),
    events: {
      'session-start': 'SessionStart',
      'user-prompt': 'UserPromptSubmit',
      stop: 'Stop',
    },
  },
  cursor: {
    configPath: join('.cursor', 'hooks.json'),
    // Capture only: Cursor's prompt-injection path is reported to discard modifications, so wiring
    // `beforeSubmitPrompt` would install a hook that looks active and never steers.
    events: { stop: 'stop' },
  },
};

/** The outcome of merging our wiring into an existing config. */
export interface HookInstallPlan {
  client: HookClient;
  /** Absolute path we would write. */
  configPath: string;
  /** The full config text to write, formatted. */
  contents: string;
  /** False when the config already contains exactly this wiring — the idempotent case. */
  changed: boolean;
  /** Human-readable summary of what this plan does. */
  summary: string[];
}

/** The command a hook entry runs. */
function hookCommand(event: HookEventKind, client: HookClient, vault: string | undefined): string {
  const parts = ['brain-hook', event, '--client', client];
  if (vault) parts.push('--vault', vault);
  return parts.join(' ');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merge our hook entries into a parsed config, returning the new config and whether it changed.
 *
 * Existing entries for other tools are preserved: we append to each event's matcher list and only
 * skip when an entry running the same command is already present. The owner's other hooks are not
 * ours to remove.
 */
function mergeHooks(
  existing: unknown,
  target: HookInstallTarget,
  client: HookClient,
  vault: string | undefined,
): { config: Record<string, unknown>; added: string[] } {
  const config: Record<string, unknown> = isRecord(existing) ? { ...existing } : {};
  const hooks: Record<string, unknown> = isRecord(config.hooks) ? { ...config.hooks } : {};
  const added: string[] = [];

  for (const [kind, clientEvent] of Object.entries(target.events) as Array<
    [HookEventKind, string]
  >) {
    const command = hookCommand(kind, client, vault);
    const matchers = Array.isArray(hooks[clientEvent])
      ? [...(hooks[clientEvent] as unknown[])]
      : [];

    // Already installed? Look for our exact command anywhere under this event.
    const alreadyThere = JSON.stringify(matchers).includes(command);
    if (alreadyThere) continue;

    matchers.push({ matcher: '*', hooks: [{ type: 'command', command }] });
    hooks[clientEvent] = matchers;
    added.push(`${clientEvent} → ${command}`);
  }

  config.hooks = hooks;
  return { config, added };
}

/**
 * Compute an install plan. Pure — `currentContents` is the config file's text (or `null` when it does
 * not exist yet), and nothing is written.
 */
export function planHookInstall(
  client: HookClient,
  currentContents: string | null,
  vault: string | undefined,
  home: string = homedir(),
): HookInstallPlan | null {
  const target = HOOK_INSTALL_TARGETS[client];
  if (!target) return null;

  let parsed: unknown = null;
  if (currentContents?.trim()) {
    try {
      parsed = JSON.parse(currentContents);
    } catch {
      // A config we cannot parse is not one we may rewrite — that would destroy the owner's settings.
      return {
        client,
        configPath: join(home, target.configPath),
        contents: currentContents,
        changed: false,
        summary: [
          `${join(home, target.configPath)} is not valid JSON — refusing to rewrite it.`,
          'Fix the file (or move it aside) and run install again.',
        ],
      };
    }
  }

  const { config, added } = mergeHooks(parsed, target, client, vault);
  const contents = `${JSON.stringify(config, null, 2)}\n`;
  const configPath = join(home, target.configPath);

  if (added.length === 0) {
    return {
      client,
      configPath,
      contents,
      changed: false,
      summary: [`${client}: already installed in ${configPath} — nothing to do.`],
    };
  }

  return {
    client,
    configPath,
    contents,
    changed: true,
    summary: [
      `${client}: adding ${added.length} hook${added.length === 1 ? '' : 's'} to ${configPath}`,
      ...added.map((line) => `  + ${line}`),
      'Hooks load at session start — restart the client for this to take effect.',
      ...(client === 'cursor'
        ? ['  note: capture only. Cursor prompt-injection is unreliable, so recall is not wired.']
        : []),
    ],
  };
}

/** Render a plan for the terminal. */
export function renderInstallPlan(plan: HookInstallPlan, dryRun: boolean): string[] {
  const lines = [...plan.summary];
  if (dryRun && plan.changed) {
    lines.push('', `--- ${plan.configPath} (dry run, not written) ---`, plan.contents.trimEnd());
  }
  return lines;
}
