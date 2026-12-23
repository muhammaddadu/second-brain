import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bridgeBinary } from './bridge-transport.js';
import { bridgeFolders, detectSetup } from './detection.js';

let home: string;
const options = () => ({
  home,
  saved: [],
  managedDirectory: join(home, 'managed'),
  outlookFile: join(home, 'saved.enc'),
  running: undefined,
});
const health = vi.fn(async () => ({
  connected: true,
  paired: true,
  qrCode: 'not for the renderer',
}));
async function installed(folder = bridgeFolders(home)[0] ?? '') {
  await mkdir(join(folder, 'store'), { recursive: true, mode: 0o700 });
  for (const file of [bridgeBinary, 'store/whatsapp.db', 'store/messages.db'])
    await writeFile(join(folder, file), 'fixture', { mode: 0o600 });
  return folder;
}
beforeEach(async () => {
  home = await mkdtemp(join(await realpath(tmpdir()), 'detect-'));
  health.mockClear();
});
afterEach(() => rm(home, { recursive: true, force: true }));
it('only checks known paths, distinguishes missing from connected and omits pairing data', async () => {
  await installed(join(home, 'another', 'whatsapp-mcp', 'whatsapp-bridge'));
  expect((await detectSetup(options(), health)).readiness.whatsapp).toBe('missing');
  expect(health).not.toHaveBeenCalled();
  const directory = await installed();
  const result = await detectSetup(options(), health);
  expect(result.readiness.whatsapp).toBe('connected');
  expect(result.bridge).toEqual({ directory, port: 8080 });
  expect(JSON.stringify(result.readiness)).not.toContain(home);
  expect(JSON.stringify(result)).not.toContain('renderer');
  await rm(join(directory, 'store', 'messages.db'));
  expect((await detectSetup(options(), health)).readiness.whatsapp).toBe('unverified');
});
it('never probes on Outlook-only setup or ambiguous paths and never starts a managed installation', async () => {
  const { managedDirectory, outlookFile } = options();
  await installed(managedDirectory);
  expect((await detectSetup(options(), health)).readiness.whatsapp).toBe('managed');
  await installed();
  await writeFile(outlookFile, 'opaque', { mode: 0o600 });
  expect((await detectSetup(options(), health)).readiness.whatsapp).toBe('ambiguous');
  expect((await detectSetup({ ...options(), outlookOnly: true }, health)).readiness.outlook).toBe(
    'saved',
  );
  expect(health).not.toHaveBeenCalled();
});
it('supports an owner-selected path, refuses aliases and distinguishes reconnect from pairing', async () => {
  const folder = await installed(join(home, 'chosen'));
  const alias = join(home, 'alias');
  await symlink(folder, alias, 'junction');
  const detect = () => detectSetup({ ...options(), saved: [alias, folder] }, health);
  health.mockResolvedValueOnce({ connected: false, paired: true, qrCode: '' });
  expect((await detect()).readiness.whatsapp).toBe('paired');
  health.mockResolvedValueOnce({ connected: false, paired: false, qrCode: 'hidden' });
  expect((await detect()).readiness.whatsapp).toBe('unpaired');
  health.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ECONNREFUSED' }));
  expect((await detect()).readiness.whatsapp).toBe('offline');
  health.mockRejectedValueOnce(new Error());
  expect((await detect()).readiness.whatsapp).toBe('unverified');
  expect(health).toHaveBeenCalledWith({ directory: folder, port: 8080 });
});
