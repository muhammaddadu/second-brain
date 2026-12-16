import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readConfig, readSecret, rememberVault, writeSecret } from './config';

const storage = vi.hoisted(() => ({
  isAsyncEncryptionAvailable: vi.fn(async () => true),
  decryptStringAsync: vi.fn(async () => {
    throw new Error('locked');
  }),
  encryptStringAsync: vi.fn(async () => Buffer.from('encrypted')),
}));
let dir: string;
vi.mock('electron', () => ({ app: { getPath: () => dir }, safeStorage: storage }));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'brain-config-'));
  vi.clearAllMocks();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('reopens the same vault without rewriting settings or polling the keychain', async () => {
  rememberVault('example');
  const file = join(dir, 'config.json');
  const modified = async () => (await stat(file, { bigint: true })).mtimeNs;
  const initial = await modified();
  rememberVault('example');
  expect(await modified()).toBe(initial);
  expect(await readSecret('builtin')).toEqual({});
  expect(storage.isAsyncEncryptionAvailable).not.toHaveBeenCalled();
  rememberVault('next');
  expect(readConfig().recent).toEqual(['next', 'example']);
});

it('preserves saved fields if the previous key cannot be decrypted', async () => {
  await writeFile(join(dir, 'config.json'), JSON.stringify({ secrets: { bedrock: 'c2F2ZWQ=' } }));
  await expect(writeSecret('bedrock', { awsAccessKeyId: 'replacement' })).rejects.toThrow('locked');
  expect(readConfig().secrets.bedrock).toBe('c2F2ZWQ=');
  expect(storage.encryptStringAsync).not.toHaveBeenCalled();
  await writeSecret('openai', { apiKey: 'example' });
  expect(readConfig().secrets.openai).toBe(Buffer.from('encrypted').toString('base64'));
});
