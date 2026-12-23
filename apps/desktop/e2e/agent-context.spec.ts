import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { electron } from './electron.mjs';

test('connects a temporary Codex profile, shares only selected context and removes only its own hooks', async () => {
  test.skip(process.platform === 'win32', 'Desktop connections use a POSIX runner.');
  const dir = await mkdtemp(join(tmpdir(), 'brain-hooks-'));
  const root = join(dir, "Ada's notes $HOME");
  const config = join(dir, 'hooks.json');
  await mkdir(root);
  await writeFile(join(root, 'RULES.md'), 'Keep decisions in Projects.');
  await writeFile(join(root, 'Editor.md'), 'latency fixes sqlite pooling');
  const original = {
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'existing-hook' }] }] },
    other: true,
  };
  await writeFile(config, JSON.stringify(original));
  const app = await electron.launch({
    args: [
      fileURLToPath(new URL('../out/main/index.js', import.meta.url)),
      `--user-data-dir=${join(dir, 'profile')}`,
    ],
    env: { ...process.env, BRAIN_VAULT: root, CODEX_HOME: dir, HOME: dir, CLAUDE_CONFIG_DIR: dir },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings' }).click();
    const row = page.getByTestId('context-codex');
    await expect(row).toContainText(config);
    await row.getByRole('button', { name: 'Connect' }).click();
    await expect(row).toContainText('trust');
    const read = async () => JSON.parse(await readFile(config, 'utf8'));
    const run = async (event: string, prompt = '') => {
      const command = (await read()).hooks[event][0].hooks[0].command;
      return execFileSync('/bin/sh', ['-c', command], {
        input: JSON.stringify({ hook_event_name: event, prompt }),
        encoding: 'utf8',
        timeout: 9000,
      });
    };
    expect((await read()).hooks.UserPromptSubmit).toBeUndefined();
    expect(await run('SessionStart')).toContain('Keep decisions in Projects.');
    await row.getByRole('combobox').selectOption('most');
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(row.getByRole('button', { name: 'Save' })).toHaveCount(0);
    expect(await run('UserPromptSubmit', 'latency fixes sqlite telemetry')).toContain(
      '3/4 key terms',
    );
    expect(await run('UserPromptSubmit', 'latency private unrelated example')).toBe('');
    await row.getByRole('button', { name: 'Disconnect' }).click();
    await expect(row.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
    expect(await read()).toEqual(original);
    // The static skill and unrelated files can coexist in the same directory.
    const skills = await page.evaluate(() => window.vault.agentSkillStatus());
    const skill = skills.find((s) => s.id === 'claude');
    const folder = join(dir, 'skills', 'second-brain-vault');
    expect(skill?.path).toBe(join(folder, 'SKILL.md'));
    await page.evaluate(() => window.vault.installAgentSkill('claude'));
    const extra = join(folder, 'custom.md');
    await writeFile(extra, 'Keep this file.');
    await page.evaluate(() => window.vault.removeAgentSkill('claude'));
    expect(await readFile(extra, 'utf8')).toBe('Keep this file.');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
