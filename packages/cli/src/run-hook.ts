/**
 * The `brain-hook` runner (E13, [ADR 0014]) — the agent-client hook surface, kept as a *separate*
 * entrypoint from `brain` on purpose: a hook runs on the client's schedule, several times a session,
 * so its startup cost is paid on the owner's latency. It therefore imports core only by its
 * side-effect-free subpaths, never the `@brain/core` barrel, which pulls in SQLite and
 * BlockNote's converter. `ambient-runtime.test.ts` guards that boundary statically.
 *
 * Two invariants, both because this code runs inside the owner's session:
 *  - **Always exit 0.** A non-zero hook exit is a broken session; there is no failure worth that.
 *  - **Print nothing unless we have something to say.** Silence leaves client defaults intact.
 *
 * Logic lives in core ({@link decideHookOutcome}); this file is argument parsing and IO, matching how
 * `run.ts` shells over core for `brain`.
 *
 * [ADR 0014]: ../../../docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { isRecallWorthwhile } from '@brain/core/ambient';
import {
  decideHookOutcome,
  nodeAmbientDeps,
  readTextOrNull,
  resolveHookVault,
} from '@brain/core/ambient-runtime';
import {
  configLocation,
  HOOK_INSTALL_TARGETS,
  planHookInstall,
  readClientConfig,
  renderInstallPlan,
  writeClientConfig,
} from '@brain/core/hook-install';
import {
  HOOK_CLIENTS,
  HOOK_EVENT_KINDS,
  type HookClient,
  type HookEventKind,
  parseHookStdin,
  renderHookResponse,
  supportsInjection,
} from '@brain/core/hooks';
import { RULES_FILE } from '@brain/core/paths';

export interface HookIo {
  env: NodeJS.ProcessEnv;
  /** The raw JSON the client wrote to our stdin. */
  stdin: string;
  out: (text: string) => void;
  /** Diagnostics only — never the hook response, and never a reason to fail. */
  err: (line: string) => void;
}

export const HOOK_USAGE = `brain-hook — keep a Second Brain vault current from agent-client hooks

Usage: brain-hook <event> --client <client> [--vault <path>]
       brain-hook install --client <client> [--vault <path>] [--dry-run]

Events:  ${HOOK_EVENT_KINDS.join(' | ')}
Clients: ${HOOK_CLIENTS.join(' | ')}

Reads the client's hook payload as JSON on stdin and writes the client's response
JSON on stdout (nothing at all when there is nothing to say). Always exits 0 —
a failing hook would break the owner's session.

The vault is found by walking up from the working directory the client reports,
or taken from --vault / BRAIN_VAULT. Capture policy comes from the vault's
RULES.md, read at hook time.

install wires these hooks into the client's own config. It is idempotent, prints
what it changed, and --dry-run shows the merged config without writing it.
Installable clients: ${Object.keys(HOOK_INSTALL_TARGETS).join(', ')}.`;

function isHookClient(value: string): value is HookClient {
  return (HOOK_CLIENTS as readonly string[]).includes(value);
}

function isHookEventKind(value: string): value is HookEventKind {
  return (HOOK_EVENT_KINDS as readonly string[]).includes(value);
}

/** Read `--name value` from argv, tolerating `--name=value`. */
function flag(argv: string[], name: string): string | undefined {
  const long = `--${name}`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === long) return argv[i + 1];
    if (arg?.startsWith(`${long}=`)) return arg.slice(long.length + 1);
  }
  return undefined;
}

/** True when `--name` is present as a bare boolean flag. */
function boolFlag(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}

/**
 * Wire `brain-hook` into a client's own config. Unlike the hook events, this is a human-run command:
 * it reports on **stdout** and returns a non-zero code on failure, because a person is reading it.
 *
 * The merge itself is a pure function ({@link planHookInstall}); this only does the file I/O, so the
 * "what would change" question is answerable without touching disk.
 */
async function installHooks(argv: string[], client: HookClient, io: HookIo): Promise<number> {
  const dryRun = boolFlag(argv, 'dry-run');
  const configPath = configLocation(client, io.env.HOME ?? homedir(), io.env);
  const current = await readClientConfig(configPath);
  const proposed = planHookInstall(
    client,
    current,
    flag(argv, 'vault') ?? io.env.BRAIN_VAULT,
    io.env.HOME,
  );
  const plan = proposed && {
    ...proposed,
    configPath,
    summary: proposed.summary.map((line) => line.replace(proposed.configPath, () => configPath)),
  };
  if (!plan) {
    io.err(
      `brain-hook install: no known config location for '${client}'. Installable: ${Object.keys(HOOK_INSTALL_TARGETS).join(', ')}.`,
    );
    return 1;
  }

  for (const line of renderInstallPlan(plan, dryRun)) io.out(line);

  if (plan.invalid) return 1;
  if (!plan.changed || dryRun) return 0;

  try {
    await writeClientConfig(configPath, current, plan.contents);
  } catch (error) {
    io.err(`brain-hook install: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  return 0;
}

/**
 * Run one hook invocation. Returns the process exit code, which is **always 0** for hook events — the
 * only non-zero exits come from `install`, which a person runs and reads.
 */
export async function runHook(argv: string[], io: HookIo): Promise<number> {
  const [event] = argv;

  if (!event || event === '--help' || event === '-h') {
    io.err(HOOK_USAGE);
    return 0;
  }

  // `install` is the one subcommand that is not a hook event: it is a human-run setup step, so it
  // reports on stdout and is checked before the event-kind guard below.
  if (event === 'install') {
    const clientArg = flag(argv, 'client');
    if (!clientArg || !isHookClient(clientArg)) {
      io.err(`brain-hook install: --client must be one of: ${HOOK_CLIENTS.join(', ')}`);
      return 1;
    }
    try {
      return await installHooks(argv, clientArg, io);
    } catch {
      io.err('Unable to read the agent settings. No changes made.');
      return 1;
    }
  }

  // An unknown event or client is a misconfiguration, not a session-breaking error: say so on stderr
  // (where clients surface hook diagnostics) and stay silent on stdout.
  if (!isHookEventKind(event)) {
    io.err(`brain-hook: unknown event '${event}' (expected: ${HOOK_EVENT_KINDS.join(', ')})`);
    return 0;
  }

  const clientArg = flag(argv, 'client');
  if (!clientArg || !isHookClient(clientArg)) {
    io.err(`brain-hook: --client must be one of: ${HOOK_CLIENTS.join(', ')}`);
    return 0;
  }

  try {
    const parsed = parseHookStdin(clientArg, io.stdin, event);
    if (!parsed || parsed.kind !== event) return 0;

    const vaultRoot = await resolveHookVault(
      parsed,
      flag(argv, 'vault') ?? io.env.BRAIN_VAULT,
      nodeAmbientDeps,
    );
    if (boolFlag(argv, 'context-only') && parsed.kind === 'session-start') {
      if (!vaultRoot) return 0;
      const rules = await readTextOrNull(join(vaultRoot, RULES_FILE));
      if (!rules?.trim()) return 0;
      const response = renderHookResponse(parsed, {
        effect: 'inject',
        context: `The owner keeps a Second Brain vault at ${JSON.stringify(vaultRoot)}. Apply these rules only when working with this vault. Ask before writing unless the owner has authorised it.\n\n${rules.trim()}`,
      });
      if (response) io.out(response);
      return 0;
    }
    let outcome = await decideHookOutcome(parsed, vaultRoot, nodeAmbientDeps);

    // Recall is the one path that needs the search index. Reached by *dynamic* import and only when
    // the client can actually take injected context, so `session-start` and `stop` never pay for
    // SQLite (ADR 0014 driver 6).
    if (
      outcome.effect === 'none' &&
      parsed.kind === 'user-prompt' &&
      vaultRoot &&
      parsed.userPrompt &&
      supportsInjection(parsed.client) &&
      // Cheap, pure gate *before* the import: loading the recall machinery costs ~400 ms, and a
      // short or all-stopword prompt would pay it only to find there was nothing to search for.
      isRecallWorthwhile(parsed.userPrompt)
    ) {
      const { recallForPrompt } = await import('./recall-hook.js');
      const env = boolFlag(argv, 'context-only')
        ? { BRAIN_DESKTOP_PROFILE: io.env.BRAIN_DESKTOP_PROFILE }
        : io.env;
      const context = await recallForPrompt(
        vaultRoot,
        parsed.userPrompt,
        env,
        undefined,
        Number(flag(argv, 'min-match') ?? 75),
        parsed.cwd,
      );
      if (context) outcome = { effect: 'inject', context };
    }

    const response = renderHookResponse(parsed, outcome);
    if (response) io.out(response);
  } catch (error) {
    // Nothing a hook can hit is worth breaking a session over — report and stay quiet.
    io.err(`brain-hook: ${error instanceof Error ? error.message : String(error)}`);
  }
  return 0;
}
