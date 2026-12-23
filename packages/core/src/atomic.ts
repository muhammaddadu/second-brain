/**
 * Atomic file write: temp-file → fsync → rename over target. Per ADR 0002, this is the vault's
 * durability primitive — a reader observes only the old bytes or the new bytes, never a torn
 * splice. The temp file is created in the target's own directory so the rename stays within one
 * filesystem (cross-device rename is not atomic).
 */
import { link, mkdir, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

let sequence = 0;

/** Write `data` to `filePath` atomically, creating parent directories as needed. */
export async function atomicWriteFile(
  filePath: string,
  data: string,
  commit?: 'create' | (() => Promise<void>),
  permissions?: 'private' | number,
): Promise<void> {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: permissions === 'private' ? 0o700 : 0o777 });
  // pid + monotonic sequence keeps concurrent writers (even in one process) from colliding.
  sequence += 1;
  const tempPath = join(dir, `.${basename(filePath)}.${process.pid}.${sequence}.tmp`);
  const handle = await open(
    tempPath,
    'wx',
    permissions === 'private' ? 0o600 : (permissions ?? 0o666) & 0o666,
  );
  try {
    try {
      await handle.writeFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (commit === 'create') {
      // Publish complete bytes without replacing another writer's file.
      await link(tempPath, filePath);
      await unlink(tempPath);
    } else {
      await commit?.();
      await rename(tempPath, filePath);
    }
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}
