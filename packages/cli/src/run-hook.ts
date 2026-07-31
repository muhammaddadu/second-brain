/**
 * The `brain-hook` runner (E13, [ADR 0014]) — the agent-client hook surface, kept as a *separate*
 * entrypoint from `brain` on purpose: a hook runs on the client's schedule, several times a session,
 * so its startup cost is paid on the owner's latency. It therefore imports core only by its
 * side-effect-free subpaths, never the `@brain/core` barrel, which pulls in WASM SQLite and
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
import { decideHookOutcome, nodeAmbientDeps, resolveHookVault } from '@brain/core/ambient-runtime';
import {
  HOOK_CLIENTS,
  HOOK_EVENT_KINDS,
  type HookClient,
  type HookEventKind,
  parseHookStdin,
  renderHookResponse,
} from '@brain/core/hooks';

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

Events:  ${HOOK_EVENT_KINDS.join(' | ')}
Clients: ${HOOK_CLIENTS.join(' | ')}

Reads the client's hook payload as JSON on stdin and writes the client's response
JSON on stdout (nothing at all when there is nothing to say). Always exits 0 —
a failing hook would break the owner's session.

The vault is found by walking up from the working directory the client reports,
or taken from --vault / BRAIN_VAULT. Capture policy comes from the vault's
RULES.md, read at hook time.`;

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

/**
 * Run one hook invocation. Returns the process exit code, which is **always 0** — the return type is
 * kept for symmetry with `run`, not because a hook may fail.
 */
export async function runHook(argv: string[], io: HookIo): Promise<number> {
  const [event] = argv;

  if (!event || event === '--help' || event === '-h') {
    io.err(HOOK_USAGE);
    return 0;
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
    if (!parsed) return 0;

    const vaultRoot = await resolveHookVault(
      parsed,
      flag(argv, 'vault') ?? io.env.BRAIN_VAULT,
      nodeAmbientDeps,
    );
    const outcome = await decideHookOutcome(parsed, vaultRoot, nodeAmbientDeps);
    const response = renderHookResponse(parsed, outcome);
    if (response) io.out(response);
  } catch (error) {
    // Nothing a hook can hit is worth breaking a session over — report and stay quiet.
    io.err(`brain-hook: ${error instanceof Error ? error.message : String(error)}`);
  }
  return 0;
}
