import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Missing is distinct from unreadable. Don't replace symlinks or loosen private permissions. */
export async function readClientConfig(path: string): Promise<string | null> {
  try {
    const entry = await lstat(path);
    if (!entry.isFile()) throw new Error('The settings path is not a regular file.');
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}
export async function writeClientConfig(path: string, current: string | null, contents: string) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, contents, { flag: 'wx', mode: 0o600 });
    if ((await readClientConfig(path)) !== current)
      throw new Error('Agent settings changed. Check them and try again.');
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
