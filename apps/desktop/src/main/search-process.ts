import { join } from 'node:path';
import type { ProviderKind } from '@brain/core';
import { app, utilityProcess } from 'electron';
import type {
  IndexStatus,
  ProviderSecretInput,
  Settings,
  VaultApi,
  VaultInfo,
} from '../shared/ipc';
import { readConfig, readSecret, readSettings } from './config';
import workerPath from './search-worker?modulePath';

type SearchApi = Pick<
  VaultApi,
  | 'keywordSearch'
  | 'search'
  | 'graph'
  | 'recall'
  | 'noteRefs'
  | 'backlinks'
  | 'resolveLink'
  | 'testProvider'
  | 'rebuildIndex'
  | 'clearSemanticIndex'
  | 'indexStats'
  | 'pauseIndexing'
  | 'builtinModelReady'
  | 'downloadBuiltinModel'
> & {
  open(
    info: VaultInfo,
    cacheDir: string,
    settings: Settings,
    secret: ProviderSecretInput,
  ): Promise<void>;
  refresh(settings: Settings, secret: ProviderSecretInput): Promise<void>;
  listModels(kind: ProviderKind, secret: ProviderSecretInput): Promise<string[]>;
  changed(paths: string[]): Promise<void>;
  importing(active: boolean): Promise<void>;
};

export type SearchCommand = {
  [K in keyof SearchApi]: [K, ...Parameters<SearchApi[K]>];
}[keyof SearchApi];
export interface Request {
  id: number;
  command: SearchCommand;
}
export type Reply =
  | { status: IndexStatus }
  | { updated: true }
  | { id: number; value: Awaited<ReturnType<SearchApi[keyof SearchApi]>> }
  | { id: number; error: string };

async function providerSettings(): Promise<[Settings, ProviderSecretInput]> {
  const settings = readSettings();
  return [settings, settings.embedding.enabled ? await readSecret(settings.embedding.kind) : {}];
}

// The editor and conflict guard must keep working even during a long initial sync or model load.
// Each process has exactly one vault and one database handle for its whole lifetime.
export function startSearch(
  info: VaultInfo,
  ready: Promise<void>,
  status: (s: IndexStatus) => void,
  updated: () => void,
) {
  const child = utilityProcess.fork(workerPath, [], { serviceName: 'Second Brain search' });
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let next = 0;
  let settingsRevision = 0;
  let closed = false;
  const paths = new Set<string>();
  let timer: NodeJS.Timeout | undefined;

  function send(...command: SearchCommand): Promise<unknown> {
    if (closed) return Promise.reject(new Error('Search process is closed'));
    return new Promise((resolve, reject) => {
      const id = ++next;
      child.postMessage({ id, command } satisfies Request);
      pending.set(id, { resolve, reject });
    });
  }

  child.on('message', (reply: Reply) => {
    if (closed) return;
    if ('status' in reply) return status(reply.status);
    if ('updated' in reply) return updated();
    const request = pending.get(reply.id);
    pending.delete(reply.id);
    if ('error' in reply) request?.reject(new Error(reply.error));
    else request?.resolve(reply.value);
  });

  function close(exited = false) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    for (const request of pending.values()) request.reject(new Error('Search process stopped'));
    pending.clear();
    status({ state: 'idle', done: 0, total: 0 });
    if (!exited) child.postMessage('close');
  }
  child.once('exit', (code) => {
    if (!closed) {
      console.error('Search process exited unexpectedly', code);
      close(true);
    }
  });

  // Start scanning only once the watcher is attached. Changes during the scan replay afterwards.
  const opened = ready.then(async () => {
    if (closed) return;
    const { settings, secrets } = readConfig();
    const cache = join(app.getPath('userData'), 'models');
    const { embedding } = settings;
    if (embedding.enabled && secrets[embedding.kind]) {
      // A locked keychain must never hold keyword search or the file watcher hostage.
      const offline = { ...settings, embedding: { ...embedding, enabled: false } };
      await send('open', info, cache, offline, {});
      if (!closed && settingsRevision === 0) void refresh().catch(report);
    } else {
      await send('open', info, cache, settings, {});
    }
  });
  function report(error: unknown) {
    if (!closed) console.error('Search failed', error);
  }
  void opened.catch(report);
  const call = async (...command: SearchCommand) => {
    await opened;
    return send(...command);
  };
  async function refresh() {
    const revision = ++settingsRevision;
    const args = await providerSettings();
    await opened;
    if (!closed && revision === settingsRevision) await send('refresh', ...args).catch(report);
  }
  return {
    call,
    close,
    refresh,
    changed(path: string) {
      if (closed) return;
      paths.add(path);
      // Fixed windows also make progress under continuous writes.
      if (!timer)
        timer = setTimeout(() => {
          timer = undefined;
          void call('changed', [...paths]).catch(report);
          paths.clear();
        }, 100);
    },
  };
}
