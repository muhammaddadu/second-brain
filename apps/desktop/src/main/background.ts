import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { localModelReady } from '@brain/core';
import { BUILTIN_EMBEDDING_MODEL, LOCAL_MODELS } from '@brain/core/local-models';
import { app } from 'electron';
import workerPath from './background-worker?modulePath';
import { readSettings } from './config';

// The random session id contains no vault data. Deleting it stops the watcher and any active batch.
// A late-starting helper also checks its id before doing any work.
function sessionPath() {
  return join(app.getPath('userData'), 'background.session');
}

export function stopBackground() {
  try {
    unlinkSync(sessionPath());
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.error('Could not stop background indexing', error);
    }
  }
}

export function startBackground(root: string) {
  const { backgroundIndexing, embedding } = readSettings();
  if (backgroundIndexing !== true || !embedding.enabled || embedding.kind !== 'builtin') return;
  const model = embedding.configs.builtin?.model || BUILTIN_EMBEDDING_MODEL;
  const cache = join(app.getPath('userData'), 'models');
  if (!LOCAL_MODELS.some((m) => m.id === model) || !localModelReady(cache, model)) return;
  const sensor = join(
    app.isPackaged ? process.resourcesPath : join(__dirname, '..'),
    'native',
    'brain-power',
  );
  const id = randomUUID();
  try {
    writeFileSync(sessionPath(), id, { mode: 0o600, flag: 'wx' });
    const child = spawn(
      process.execPath,
      [workerPath, sessionPath(), id, root, cache, model, sensor],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        cwd: app.getPath('userData'),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    child.once('error', (error) => console.error('Background indexing unavailable', error));
    child.unref();
  } catch (error) {
    console.error('Could not start background indexing', error);
  }
}
