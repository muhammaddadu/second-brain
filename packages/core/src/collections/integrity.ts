import { createHmac, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CollectionError } from './model.js';

// Detect corruption or edits to a schedule in isolation. The user's OS account
// and private profile are the trust boundary, not a defence against local admin.
export function integrity(profile: string, content: string, create = false) {
  const path = join(profile, 'collection-integrity.key');
  if (create && !lstatSync(path, { throwIfNoEntry: false })) {
    try {
      writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if (!(e instanceof Error && 'code' in e && e.code === 'EEXIST')) throw e;
    }
  }
  const file = lstatSync(path);
  if (
    !file.isFile() ||
    file.size !== 32 ||
    file.nlink !== 1 ||
    (process.platform !== 'win32' && (file.uid !== process.getuid?.() || file.mode & 0o077))
  )
    throw new CollectionError('Restore the desktop profile before continuing.');
  return createHmac('sha256', readFileSync(path)).update(content).digest('hex');
}
