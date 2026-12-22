import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { basename, dirname, join } from 'node:path';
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

export function nativeDirectory() {
  return join(app.isPackaged ? process.resourcesPath : join(__dirname, '..'), 'native');
}

// Using the main executable for the detached watcher leaves the editor marked
// “Running in Background” in the Dock. The bundled helper has LSUIElement set.
function watcherExecutable() {
  if (process.platform !== 'darwin') return process.execPath;
  const helper = `${basename(process.execPath)} Helper`;
  return join(
    dirname(process.execPath),
    '..',
    'Frameworks',
    `${helper}.app`,
    'Contents',
    'MacOS',
    helper,
  );
}

function editorCommand() {
  const profile = `--user-data-dir=${app.getPath('userData')}`;
  if (app.isPackaged)
    return ['/usr/bin/open', join(process.resourcesPath, '../..'), '--args', profile];
  return [process.execPath, join(__dirname, 'index.js'), profile];
}

export function startBackground(root: string) {
  const { backgroundIndexing, embedding } = readSettings();
  if (backgroundIndexing !== true || !embedding.enabled || embedding.kind !== 'builtin') return;
  const model = embedding.configs.builtin?.model || BUILTIN_EMBEDDING_MODEL;
  const cache = join(app.getPath('userData'), 'models');
  if (!LOCAL_MODELS.some((m) => m.id === model) || !localModelReady(cache, model)) return;
  const sensor = join(nativeDirectory(), 'brain-power');
  const mac = process.platform === 'darwin';
  const launch = mac ? editorCommand() : [];
  const id = randomUUID();
  try {
    writeFileSync(sessionPath(), id, { mode: 0o600, flag: 'wx' });
    const child = spawn(
      watcherExecutable(),
      [workerPath, sessionPath(), id, root, cache, model, sensor, ...launch],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        cwd: app.getPath('userData'),
        detached: true,
        // EOF hands the menu to the watcher only after the editor exits.
        stdio: mac ? ['pipe', 'ignore', 'ignore'] : 'ignore',
        windowsHide: true,
      },
    );
    child.once('error', (error) => console.error('Background indexing unavailable', error));
    // Keep the pipe alive while the editor runs without holding up quit.
    if (child.stdin instanceof Socket) child.stdin.unref();
    child.unref();
  } catch (error) {
    console.error('Could not start background indexing', error);
  }
}
