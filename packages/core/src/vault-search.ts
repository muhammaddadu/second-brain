import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createEmbeddingAdapter } from './embeddings.js';
import { embeddingAdapterFromEnv } from './embeddings-env.js';
import { localModelReady } from './embeddings-local.js';
import { BUILTIN_EMBEDDING_MODEL, LOCAL_MODELS } from './local-models.js';
import { SNIPPET_CLOSE, SNIPPET_OPEN } from './paths.js';
import { hybridSearch, indexPath, openSearchIndex, syncIndex } from './search.js';
import type { Vault } from './vault.js';

function profileDir(env: NodeJS.ProcessEnv) {
  if (env.BRAIN_DESKTOP_PROFILE) return env.BRAIN_DESKTOP_PROFILE;
  const home = homedir();
  const parent =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? (env.APPDATA ?? join(home, 'AppData', 'Roaming'))
        : (env.XDG_CONFIG_HOME ?? join(home, '.config'));
  return join(parent, 'Second Brain');
}

/** Never inherit remote endpoints, credentials or download permission from the desktop. */
export async function searchProvider(vault: Vault, env: NodeJS.ProcessEnv) {
  if (env.BRAIN_EMBED !== undefined) return embeddingAdapterFromEnv(env);
  try {
    const profile = profileDir(env);
    const config = JSON.parse(await readFile(join(profile, 'config.json'), 'utf8'));
    const embedding = config?.settings?.embedding;
    if (
      !Array.isArray(config?.recent) ||
      !config.recent.includes(vault.root) ||
      embedding?.enabled !== true ||
      embedding.kind !== 'builtin'
    )
      return null;
    const id = embedding.configs?.builtin?.model || BUILTIN_EMBEDDING_MODEL;
    const model = LOCAL_MODELS.find((m) => m.id === id)?.id;
    const cacheDir = join(profile, 'models');
    if (!model || !localModelReady(cacheDir, model)) return null;
    return createEmbeddingAdapter({ kind: 'builtin', model, cacheDir, localFilesOnly: true });
  } catch {
    return null;
  }
}

/** Headless callers open the same index and use the editor's ranking, without UI highlight markup. */
export async function searchVault(vault: Vault, query: string, env: NodeJS.ProcessEnv, limit = 20) {
  const index = openSearchIndex(indexPath(vault));
  try {
    await syncIndex(vault, index);
    const hits = await hybridSearch(index, query, await searchProvider(vault, env), limit);
    return hits.map((hit) => ({
      ...hit,
      snippet: hit.snippet.replaceAll(SNIPPET_OPEN, '').replaceAll(SNIPPET_CLOSE, ''),
    }));
  } finally {
    index.close();
  }
}
