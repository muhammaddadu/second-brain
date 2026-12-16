import { execFile } from 'node:child_process';
import { release } from 'node:os';
import { join } from 'node:path';
import { type SearchHit, SNIPPET_CLOSE, SNIPPET_OPEN } from '@brain/core';
import { app } from 'electron';
import type { AppleStatus } from '../shared/ipc';

function run(input?: string): Promise<string> {
  if (
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    Number.parseInt(release(), 10) < 25
  )
    return Promise.resolve(input ? '' : 'unsupported');
  const root = app.isPackaged ? process.resourcesPath : join(__dirname, '..');
  return new Promise((resolve) => {
    const child = execFile(
      join(root, 'native', 'brain-summary'),
      input ? [] : ['--check'],
      { timeout: input ? 20000 : 2500, maxBuffer: 8192 },
      (error, stdout) => resolve(error ? '' : stdout.trim()),
    );
    child.stdin?.on('error', () => {}); // The model can become unavailable before it reads stdin.
    child.stdin?.end(input);
  });
}

export async function appleStatus(): Promise<AppleStatus> {
  const status = await run();
  return status === 'available' || status === 'pending' || status === 'disabled'
    ? status
    : 'unsupported';
}

let busy = false;
export async function summarise(hits: SearchHit[]): Promise<string | null> {
  if (busy || !Array.isArray(hits) || hits.length === 0) return null;
  busy = true;
  try {
    const excerpts = hits.slice(0, 3).map(({ title, snippet }, i) => ({
      source: i + 1,
      title: title.slice(0, 100),
      text: snippet.slice(0, 400).replaceAll(SNIPPET_OPEN, '').replaceAll(SNIPPET_CLOSE, ''),
    }));
    return (await run(JSON.stringify(excerpts))) || null;
  } finally {
    busy = false;
  }
}
