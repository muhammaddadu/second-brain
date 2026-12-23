import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { electron } from './electron.mjs';

test('review a CLI lesson, recall it in a fresh agent session and withdraw it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brain-review-'));
  const project = join(dir, 'Atlas');
  const root = join(dir, 'Notes');
  await mkdir(project);
  await mkdir(root);
  const env = {
    ...process.env,
    BRAIN_VAULT: root,
    HOME: dir,
    CODEX_HOME: dir,
    CLAUDE_CONFIG_DIR: dir,
  };
  const app = await electron.launch({
    args: [
      fileURLToPath(new URL('../out/main/index.js', import.meta.url)),
      `--user-data-dir=${join(dir, 'profile')}`,
    ],
    env,
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, project);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const cli = (script: string, args: string[], input = '') =>
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL(`../../../packages/cli/dist/${script}.js`, import.meta.url)),
          ...args,
        ],
        { encoding: 'utf8', input, env, timeout: 9000 },
      );
    const recall = () =>
      cli(
        'hook',
        ['user-prompt', '--client', 'codex', '--context-only'],
        JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          cwd: project,
          prompt: 'SQLite migration checks',
        }),
      );
    await button('Agent memory').click();
    await button('Add project').click();
    await expect(button('Pause')).toBeVisible();
    const args = [
      'memory',
      'propose',
      '--project',
      project,
      '--title',
      'SQLite migration checks',
      '--lesson',
      'Run the migration test before changing the schema.',
      '--evidence',
      'A clean database passed, but an upgrade from the previous release failed until the index was rebuilt.',
      '--source',
      'tests/migration.test.ts',
    ];
    expect(cli('cli', args)).toContain('"created":true');
    await expect(button('Agent memory 1')).toBeVisible();
    await expect(page.getByText('SQLite migration checks', { exact: true })).toBeVisible();
    expect(recall()).toBe('');
    await page.screenshot({
      path: test.info().outputPath('review.png'),
      animations: 'disabled',
      scale: 'css',
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(760, 540));
    await page.evaluate(() => window.vault.setSettings({ theme: 'dark' }));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: test.info().outputPath('compact.png'),
      animations: 'disabled',
      scale: 'css',
    });
    await button('Reject').click();
    await button('History').click();
    await button('Return to inbox').click();
    await button('Inbox (1)').click();
    await button('Edit').click();
    await expect(page.getByLabel('Lesson', { exact: true })).toBeFocused();
    await page
      .getByLabel('Lesson', { exact: true })
      .fill('Test SQLite migration checks with an existing database.');
    await button('Save and approve').click();
    await button('Approved').click();
    await expect(button('Retire')).toBeVisible();
    const text = recall();
    expect(text).toContain('with an existing database');
    expect(text).not.toMatch(/migration.test.ts|clean database|before changing/);
    await button('Pause').click();
    await expect(button('Resume')).toBeVisible();
    expect(recall()).toBe('');
    await button('Resume').click();
    await expect(button('Pause')).toBeVisible();
    const changes = [...args];
    changes[changes.indexOf('--lesson') + 1] =
      'Test SQLite migration checks with two database versions.';
    const match = JSON.parse(cli('cli', changes));
    expect(match.status).toBe('approved');
    expect(cli('cli', [...changes, '--supersede', match.reference])).toContain('"created":true');
    await button('Inbox (1)').click();
    await page.getByText(/Replaces .* on approval/).click();
    await expect(
      page.getByText('Test SQLite migration checks with an existing database.', { exact: true }),
    ).toBeVisible();
    await button('Approve').click();
    await button('Approved').click();
    await expect(button('Retire')).toHaveCount(1);
    expect(recall()).toContain('two database versions');
    expect(recall()).not.toContain('existing database');
    await button('Retire').click();
    await expect(button('Retire')).toHaveCount(0);
    expect(recall()).toBe('');
    expect(cli('cli', args)).toContain('"created":false');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
