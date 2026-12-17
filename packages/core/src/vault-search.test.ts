import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MINILM } from './local-models.js';
import { openVault } from './vault.js';
import { searchProvider } from './vault-search.js';

it('discovers only a downloaded built-in model for a recognised vault and respects overrides', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'brain-search-'));
  const vault = openVault(join(profile, 'known'));
  const env = { BRAIN_DESKTOP_PROFILE: profile };
  const settings = async (kind: string) =>
    writeFile(
      join(profile, 'config.json'),
      JSON.stringify({
        recent: [vault.root],
        settings: { embedding: { enabled: true, kind, configs: { builtin: { model: MINILM } } } },
      }),
    );
  try {
    await settings('builtin');
    expect(await searchProvider(vault, env)).toBeNull();
    const cache = join(profile, 'models', MINILM);
    await mkdir(join(cache, 'onnx'), { recursive: true });
    for (const path of [
      'config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/model_quantized.onnx',
    ])
      await writeFile(join(cache, path), '');
    expect((await searchProvider(vault, env))?.model).toBe(MINILM);
    expect(await searchProvider(openVault(join(profile, 'other')), env)).toBeNull();
    expect(await searchProvider(vault, { ...env, BRAIN_EMBED: 'off' })).toBeNull();
    await settings('openai');
    expect(await searchProvider(vault, env)).toBeNull();
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
