/** Runs under the bundled Node runtime after the editor closes. No renderer, credentials or downloads. */
import { fork, spawn } from 'node:child_process';
import { readFileSync, unlinkSync, watch } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { dirname } from 'node:path';
import {
  createEmbeddingAdapter,
  embedPending,
  indexPath,
  isDrawing,
  isNoteFile,
  isVault,
  loadVault,
  localModelReady,
  openSearchIndex,
  syncIndex,
  watchVault,
} from '@brain/core';
import { showBackgroundMenu } from './background-menu';
import { monitorPower } from './background-power';
import { backgroundQueue } from './background-queue';

const [lease, id, root, cacheDir, model, sensor, editor, ...args] = process.argv.slice(2);
if (!lease || !id || !root || !cacheDir || !model || !sensor) process.exit(1);

function current() {
  try {
    return !!lease && readFileSync(lease, 'utf8') === id;
  } catch {
    return false;
  }
}

if (!current() || !(await isVault(root))) process.exit(0);
const vault = await loadVault(root);
try {
  setPriority(constants.priority.PRIORITY_LOW);
} catch {
  // Some hosts disallow changing priority. The local adapter still caps CPU threads.
}

if (process.send) {
  // A disposable process releases the ONNX session and all native allocations after the batch.
  process.once('disconnect', () => process.exit(0));
  process.once('message', async ({ paths }: { paths: string[] | null }) => {
    if (!current() || !localModelReady(cacheDir, model)) process.exit(1);
    const index = openSearchIndex(indexPath(vault));
    try {
      await syncIndex(vault, index, paths ?? undefined);
      const adapter = await createEmbeddingAdapter({
        kind: 'builtin',
        model,
        cacheDir,
        localFilesOnly: true,
      });
      if (adapter) await embedPending(index, adapter);
    } finally {
      index.close();
    }
    process.exit(0);
  });
} else {
  const queue = backgroundQueue({
    monitor: (notify) => monitorPower(sensor, notify),
    run(batch, done) {
      const task = fork(import.meta.filename, process.argv.slice(2), {
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        windowsHide: true,
      });
      task.on('error', () => task.kill());
      task.once('close', (code) => done(code === 0));
      task.send({ paths: batch }, (error) => {
        if (error) task.kill();
      });
      return () => task.kill();
    },
  });
  const stop = () => {
    queue.close();
    process.exit(0);
  };
  const session = watch(lease, () => {
    if (!current()) stop();
  });
  session.on('error', stop);
  if (!current()) stop();
  process.once('SIGTERM', stop);
  if (process.platform === 'darwin' && editor) {
    // While a windowless editor is still running it owns the menu. After normal
    // quit the detached watcher takes over, without keeping Electron UI alive.
    process.stdin.once('end', () => {
      if (!current()) return stop();
      showBackgroundMenu(dirname(sensor), {
        ready() {},
        open() {
          if (!current()) return stop();
          const env = { ...process.env };
          delete env.ELECTRON_RUN_AS_NODE;
          const child = spawn(editor, args, { env, detached: true, stdio: 'ignore' });
          child.once('error', (error) => console.error('Could not open editor', error));
          child.unref();
        },
        quit() {
          if (current()) unlinkSync(lease);
          stop();
        },
        unavailable: stop,
      });
    });
    process.stdin.resume();
  }
  const watcher = watchVault(vault, ({ path }) => {
    if (isNoteFile(path) || isDrawing(path)) queue.changed(path);
  });
  await watcher.ready;
  queue.ready();
}
