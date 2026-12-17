import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  CONTEXT_CLIENTS,
  type Connection,
  type ContextClient,
  configLocation,
  contextPlan,
  MATCH_MODES,
  type MatchMode,
  quoteArgument,
  readClientConfig,
  writeClientConfig,
} from '@brain/core/hook-install';
import { app } from 'electron';

function runner() {
  const entry = createRequire(import.meta.url).resolve('@brain/cli');
  return `env ELECTRON_RUN_AS_NODE=1 BRAIN_DESKTOP_PROFILE=${quoteArgument(app.getPath('userData'))} ${quoteArgument(process.execPath)} ${quoteArgument(join(dirname(entry), 'hook.js'))}`;
}

async function connection(
  client: ContextClient,
  vault: string,
  next?: MatchMode | null,
): Promise<Connection> {
  const path = configLocation(client, app.getPath('home'), process.env);
  try {
    const current = await readClientConfig(path);
    const plan = contextPlan(client, current, vault, runner(), next);
    if (next !== undefined && (plan.mode !== null || next !== null))
      await writeClientConfig(path, current, plan.contents);
    return { client, path, mode: next === undefined ? plan.mode : next };
  } catch (error) {
    const problem =
      error instanceof Error && error.message === 'A different vault is connected'
        ? 'Disconnect the other vault first.'
        : 'Check the settings file. We left it unchanged.';
    return { client, path, mode: null, problem };
  }
}
export async function connections(vault: string) {
  return process.platform === 'win32'
    ? []
    : Promise.all(CONTEXT_CLIENTS.map((client) => connection(client, vault)));
}
export async function configureContext(
  client: ContextClient,
  vault: string,
  mode: MatchMode | null,
) {
  if (
    process.platform === 'win32' ||
    !CONTEXT_CLIENTS.includes(client) ||
    (mode !== null && !Object.hasOwn(MATCH_MODES, mode))
  )
    throw new Error('Unknown connection');
  return connection(client, vault, mode);
}
