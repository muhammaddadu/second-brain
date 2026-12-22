import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { NoteConflictError } from './errors.js';
import { BRAIN_DIR } from './paths.js';

const WAIT_MS = 3000;
const RETRY_MS = 10;
const SQLITE_BUSY = 5;

/**
 * Coordinate the final hash check and publication across processes. No note data or
 * schema lives here. SQLite releases its OS lock even if a writer crashes. Keep this
 * separate from search so a long index rebuild cannot block an editor save.
 */
export async function withVaultWriteLock<T>(root: string, commit: () => Promise<T>): Promise<T> {
  const dir = join(root, BRAIN_DIR);
  await mkdir(dir, { recursive: true });
  const require = createRequire(import.meta.url);
  const { DatabaseSync }: typeof import('node:sqlite') = require('node:sqlite');
  const lock = new DatabaseSync(join(dir, 'writes.db'));
  try {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      try {
        lock.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if (!(error instanceof Error && 'errcode' in error && error.errcode === SQLITE_BUSY))
          throw error;
        if (Date.now() >= deadline)
          throw new NoteConflictError('Another write is in progress. Read the note again.');
        // A synchronous busy timeout would deadlock writers on the same event loop.
        await delay(RETRY_MS);
      }
    }
    return await commit();
  } finally {
    lock.close();
  }
}
