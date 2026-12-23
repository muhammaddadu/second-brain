import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { electron } from './electron.mjs';

test('install, preview, recover and remove a scoped collection without losing a manual edit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brain collections '));
  const root = join(dir, 'Field notes');
  const file = join(dir, 'route.json');
  const project = join(root, 'Projects', 'Trail guide.note.json');
  const row = (id: string, text: string) => ({
    id,
    text,
    sender: 'rowan',
    at: new Date(Date.now() - 60000).toISOString(),
  });
  const entries = [
    row('first', 'Can you check the ridge map in flight mode?'),
    row('second', 'The footbridge is open. We can remove the detour.'),
    { ...row('first', 'I booked the trail inspection for Friday.'), sender: 'cass' },
  ];
  await mkdir(root);
  await writeFile(
    file,
    JSON.stringify([...entries, { ...row('other', 'Private other sender'), sender: 'ROWAN' }]),
  );
  const app = await electron.launch({
    args: [
      fileURLToPath(new URL('../out/main/index.js', import.meta.url)),
      `--user-data-dir=${join(dir, 'profile')}`,
    ],
    env: {
      ...process.env,
      BRAIN_NO_VIBRANCY: '1',
      BRAIN_VAULT: root,
      HOME: dir,
      CODEX_HOME: dir,
      CLAUDE_CONFIG_DIR: dir,
    },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(6000);
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, file);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const shot = async (name: string) => {
      await page.mouse.move(8, 10);
      await page.locator('main').evaluate((el) => (el.scrollTop = 0));
      await page.screenshot({
        path: test.info().outputPath(`${name}.png`),
        scale: 'css',
        animations: 'disabled',
      });
      expect(
        await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBeTruthy();
    };
    await page.evaluate(() => window.vault.setSettings({ theme: 'light' }));
    await button('Living Collections').click();
    await expect(button('Try sample')).toBeVisible();
    await shot('library');
    await page.getByRole('button', { name: /People & Projects/ }).click();
    await page.getByText('Advanced', { exact: true }).click();
    await button('Choose JSON file').click();
    await button('Choose people').click();
    for (const [scope, name] of [
      ['rowan', 'Rowan Mills'],
      ['cass', 'Cass Ellis'],
    ] as const) {
      await page.getByLabel(`Select ${scope}`, { exact: true }).check();
      await page.getByLabel(`Name for ${scope}`).fill(name);
    }
    await page.getByLabel('Project', { exact: true }).fill('Trail guide');
    await shot('source');
    await button('Continue').click();
    await page.getByRole('combobox', { name: 'Schedule' }).selectOption('desktop');
    await page.getByRole('combobox', { name: 'Interval' }).selectOption('15');
    await page.getByRole('checkbox', { name: /reviewed the vault rules/ }).check();
    await shot('schedule');
    await button('Preview changes').click();
    await expect(button('Install collection')).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Private other sender');
    await expect(readFile(project)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(page.locator('main')).toContainText('I booked the trail inspection');
    await shot('preview');
    await button('Install collection').click();
    await expect(button('Run now')).toBeVisible();
    await expect(page.getByText('Your vault is empty.')).toHaveCount(0);
    await expect(button('People')).toBeVisible();
    await expect(button('Projects')).toBeVisible();
    await shot('installed');
    await page
      .getByRole('article')
      .getByRole('button', { name: 'Rowan Mills', exact: true })
      .click();
    const title = page.getByTestId('note-title');
    await expect(title).toHaveValue('Rowan Mills');
    const projectLink = page.locator('.wikilink[data-display="Trail guide"]');
    await expect(projectLink).toBeVisible();
    await shot('person-note');
    await projectLink.click();
    await expect(title).toHaveValue('Trail guide');
    const personLink = page.locator('.wikilink[data-display="Cass Ellis"]');
    await expect(personLink).toBeVisible();
    await shot('project-note');
    await personLink.click();
    await expect(title).toHaveValue('Cass Ellis');
    await button('Back').click();
    await expect(title).toHaveValue('Trail guide');
    await button('Living Collections').click();
    await expect(button('Run now')).toBeVisible();
    const note = JSON.parse(await readFile(project, 'utf8'));
    note.blocks.push({ type: 'paragraph', content: 'Keep this hand-written update.' });
    await writeFile(project, JSON.stringify(note));
    await rename(file, `${file}.offline`);
    await button('Run now').click();
    await expect(button('Repair')).toBeVisible();
    await shot('repair');
    await writeFile(
      file,
      JSON.stringify([...entries, row('third', 'The final route is six miles.')]),
    );
    await button('Run now').click();
    await expect(button('Repair')).toHaveCount(0);
    await button('Run now').click();
    await expect(button('Pause')).toBeEnabled();
    const saved = await readFile(project, 'utf8');
    expect(saved).toContain('Keep this hand-written update.');
    expect(saved.match(/LC-[a-f0-9]{24}/g)).toHaveLength(4);
    await button('Edit').click();
    await button('Continue').click();
    await page.getByRole('combobox', { name: 'Interval' }).selectOption('30');
    await page.getByRole('checkbox', { name: /reviewed the vault rules/ }).check();
    await button('Preview changes').click();
    await expect(page.locator('main')).toContainText('No note changes');
    await button('Save changes').click();
    await button('Pause').click();
    await expect(button('Resume')).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(740, 580));
    await page.evaluate(() => window.vault.setSettings({ theme: 'dark' }));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await shot('compact');
    await button('Resume').click();
    await button('Remove').click();
    await button('Remove collection').click();
    await expect(button('Run now')).toHaveCount(0);
    expect(await readFile(project, 'utf8')).toBe(saved);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('drafts a plan in everyday language without opening a connection or enabling anything', async () => {
  test.skip(process.platform === 'win32', 'POSIX fixture CLI');
  const dir = await mkdtemp(join(tmpdir(), 'brain assistant '));
  const root = join(dir, 'Field notes');
  await mkdir(root);
  const reply = {
    answer: 'What should I call the project?',
    ready: false,
    plan: {
      mode: 'notes',
      source: 'whatsapp',
      kind: 'linked',
      project: '',
      people: [],
      minutes: 15,
      tone: '',
      allow: '',
      never: '',
      sensitivity: 'strict',
      rules: [],
      holds: [],
    },
  };
  // Only this isolated fake executable is allowed to answer.
  await writeFile(
    join(dir, 'codex'),
    `#!/bin/sh\n/bin/cat >/dev/null\necho '${JSON.stringify(reply)}'\n`,
    { mode: 0o700 },
  );
  const app = await electron.launch({
    args: [
      fileURLToPath(new URL('../out/main/index.js', import.meta.url)),
      `--user-data-dir=${join(dir, 'profile')}`,
    ],
    env: {
      ...process.env,
      PATH: dir,
      HOME: dir,
      CODEX_HOME: dir,
      CLAUDE_CONFIG_DIR: dir,
      BRAIN_NO_VIBRANCY: '1',
      BRAIN_VAULT: root,
    },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1160, 760));
    await page.evaluate(() => window.vault.setSettings({ theme: 'light' }));
    await page.getByRole('button', { name: 'Living Collections', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Message' });
    await expect(input).toBeVisible();
    const shot = async (name: string) => {
      await page.mouse.move(4, 4);
      await page.screenshot({
        path: test.info().outputPath(`${name}.png`),
        scale: 'css',
        animations: 'disabled',
      });
    };
    await shot('library');
    await input.fill(
      'Keep notes on the people helping with my walking guide. Check WhatsApp every 15 minutes.',
    );
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText(reply.answer)).toBeVisible();
    await shot('question');
    await expect(page.getByRole('button', { name: 'Enable automatic replies' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Install collection' })).toHaveCount(0);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
