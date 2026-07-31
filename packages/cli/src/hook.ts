#!/usr/bin/env node
/**
 * `brain-hook` binary entry — reads the client's hook payload from stdin and wires {@link runHook} to
 * the real process. All logic lives in `run-hook.ts`; this file is intentionally trivial.
 *
 * Deliberately never sets a non-zero exit code: this process runs inside the owner's agent session,
 * and a failing hook breaks that session. Even an unhandled rejection is reported and swallowed.
 */
import { runHook } from './run-hook.js';

/** Collect all of stdin. Clients pipe a single JSON object and close. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

readStdin()
  .then((stdin) =>
    runHook(process.argv.slice(2), {
      env: process.env,
      stdin,
      out: (text) => process.stdout.write(`${text}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
    }),
  )
  .catch((error) => {
    process.stderr.write(`brain-hook: ${error instanceof Error ? error.message : String(error)}\n`);
  });
