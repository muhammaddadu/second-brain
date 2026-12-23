/**
 * E12 E2E (ADR 0013): the two things that have to be true in the *real built app*, not just in unit
 * tests — (1) pointing the app at a pre-existing folder of plain `.md` files opens and edits them in
 * place, and (2) creating a vault with Markdown selected produces `.md` notes and shows the one-time
 * normalization notice exactly once.
 *
 * This also guards the bundling risk from LEARNINGS: a Markdown vault makes the Electron **main**
 * process render blocks → Markdown, which loads `@blocknote/server-util` (jsdom) at runtime. If that
 * dep stops being external/resolvable in the built app, saving here fails and this spec catches it.
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { IPC } from '../src/shared/ipc';
import { electron } from './electron.mjs';

const mainEntry = fileURLToPath(new URL('../out/main/index.js', import.meta.url));

/** A folder of plain Markdown notes, as if the owner already had one (no .brain/, no frontmatter). */
async function seedMarkdownFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'brain-existing-md-'));
  await mkdir(join(root, 'Notes'), { recursive: true });
  await writeFile(
    join(root, 'Notes', 'Hand written.md'),
    '# Hand written\n\nI wrote this in a text editor.\n',
    'utf8',
  );
  await writeFile(
    join(root, 'Notes', 'With header.md'),
    '---\ntitle: With header\ntags:\n  - existing\n---\n\nFrontmatter came from another tool.\n',
    'utf8',
  );
  await writeFile(
    join(root, 'Notes', 'Brief.md'),
    '---\ntitle: Plans: autumn\ntags: [projects]\n---\n\nKeep the original body.  \nNext line.\n',
  );
  await writeFile(
    join(root, 'Notes', 'Meeting.md'),
    '---\ntitle: "Unclosed\n---\n\nMeeting notes.\n',
  );
  return root;
}

test.describe('an existing Markdown folder', () => {
  let app: ElectronApplication;
  let window: Page;
  let root: string;
  let userData: string;

  test.beforeAll(async () => {
    root = await seedMarkdownFolder();
    userData = await mkdtemp(join(tmpdir(), 'brain-userdata-md-'));
    app = await electron.launch({
      args: [mainEntry, `--user-data-dir=${userData}`],
      env: { ...process.env, BRAIN_VAULT: root },
    });
    window = await app.firstWindow();
  });

  test.afterAll(async () => {
    await app?.close();
    if (root) await rm(root, { recursive: true, force: true });
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  test('opens in place, with the existing notes listed and no import step', async () => {
    await expect(window.getByTestId('vault-name')).toBeVisible({ timeout: 8000 });
    await window.getByRole('button', { name: 'Notes' }).click();
    await expect(window.getByRole('button', { name: 'Hand written' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'With header' })).toBeVisible();
  });

  test('the Markdown notice leaves the update button usable', async () => {
    const notice = window.getByTestId('markdown-vault-notice');
    await expect(notice).toBeVisible();
    await app.evaluate(({ BrowserWindow }, channel) => {
      BrowserWindow.getAllWindows()[0].webContents.send(channel, {
        state: 'ready',
        version: '1.2.3',
      });
    }, IPC.updateStatus);
    const banner = window.getByTestId('update-banner');
    await expect(banner).toContainText('1.2.3');
    await banner.getByRole('button', { name: 'Restart to update' }).click({ trial: true });
    await banner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner).toHaveCount(0);
    await expect(notice).toBeVisible();
  });

  test('shows the Markdown notice once, then not again after dismissal', async () => {
    const notice = window.getByTestId('markdown-vault-notice');
    await expect(notice).toBeVisible({ timeout: 8000 });
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toHaveCount(0);

    // Reload the renderer: dismissal is remembered per vault.
    await window.reload();
    await expect(window.getByTestId('vault-name')).toBeVisible({ timeout: 8000 });
    await expect(window.getByTestId('markdown-vault-notice')).toHaveCount(0);
  });

  test('edits a hand-written note and keeps it a .md file', async () => {
    await window.getByRole('button', { name: 'Notes' }).click();
    await window.getByRole('button', { name: 'Hand written' }).click();
    await expect(window.getByTestId('note-title')).toHaveValue('Hand written', { timeout: 8000 });
    await expect(window.getByTestId('note-format')).toHaveText('Markdown');

    const editor = window.locator('.bn-editor');
    await editor.click();
    await window.keyboard.press('End');
    await window.keyboard.type(' Edited in the app.');

    // Autosave debounces; poll the file until the edit lands.
    const notePath = join(root, 'Notes', 'Hand written.md');
    await expect
      .poll(async () => readFile(notePath, 'utf8'), { timeout: 10_000 })
      .toContain('Edited in the app.');

    const text = await readFile(notePath, 'utf8');
    expect(text).toContain('I wrote this in a text editor.');
    // Still Markdown — and no stray JSON note appeared alongside it.
    await expect(stat(join(root, 'Notes', 'Hand written.note.json'))).rejects.toThrow();
  });

  test('a broken YAML header opens safely and only the corrected header is saved', async () => {
    const file = join(root, 'Notes', 'Brief.md');
    const before = await readFile(file, 'utf8');
    await window.getByRole('button', { name: 'Brief', exact: true }).click();
    const panel = window.getByTestId('header-recovery');
    await expect(panel).toContainText('Keep the original body.');
    await expect(panel).not.toContainText('vault:read-note');
    await expect(window.getByTestId('note-title')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Edit header' }).click();
    const header = panel.getByLabel('YAML header');
    await expect(header).toHaveValue('title: Plans: autumn\ntags: [projects]\n');
    await header.fill('title: First\ntitle: Duplicate');
    await panel.getByRole('button', { name: 'Save header' }).click();
    await expect(panel.getByRole('status')).toContainText('line 2');
    expect(await readFile(file, 'utf8')).toBe(before);
    await header.fill('title: "Plans: autumn"\ntags: [projects]');
    await panel.getByRole('button', { name: 'Save header' }).click();
    await expect(window.getByTestId('note-title')).toHaveValue('Plans: autumn');
    await expect(window.locator('.bn-editor')).toContainText('Keep the original body.');
    expect(await readFile(file, 'utf8')).toBe(before.replace('Plans: autumn', '"Plans: autumn"'));
  });

  test('a repair never overwrites an external edit', async () => {
    await window.getByRole('button', { name: 'Meeting', exact: true }).click();
    const panel = window.getByTestId('header-recovery');
    await panel.getByRole('button', { name: 'Edit header' }).click();
    await panel.getByLabel('YAML header').fill('title: My draft');
    const file = join(root, 'Notes', 'Meeting.md');
    const external = '---\ntitle: External edit\n---\n\nNew details.\n';
    await writeFile(file, external);
    await expect(panel.getByRole('alert')).toContainText('changed elsewhere');
    await expect(panel.getByLabel('YAML header')).toHaveValue('title: My draft');
    await expect(panel.getByRole('button', { name: 'Save header' })).toBeDisabled();
    await panel.getByRole('button', { name: 'Reload from disk' }).click();
    await expect(window.getByTestId('note-title')).toHaveValue('External edit');
    expect(await readFile(file, 'utf8')).toBe(external);
  });

  test('a new note in this vault is a .md file', async () => {
    await window.getByRole('button', { name: 'Notes', exact: true }).click({ button: 'right' });
    await window.getByTestId('context-menu').getByRole('button', { name: 'New note' }).click();
    await expect(window.getByTestId('note-title')).toHaveValue('Untitled', { timeout: 8000 });
    await expect(window.getByTestId('note-format')).toHaveText('Markdown');
    await stat(join(root, 'Notes', 'Untitled.md'));
  });
});

test.describe('creating a Markdown vault from the welcome screen', () => {
  let app: ElectronApplication;
  let window: Page;
  let home: string;
  let userData: string;

  test.beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'brain-home-md-'));
    userData = await mkdtemp(join(tmpdir(), 'brain-userdata-new-md-'));
    const env = { ...process.env, BRAIN_HOME: home };
    env.BRAIN_VAULT = undefined;
    app = await electron.launch({ args: [mainEntry, `--user-data-dir=${userData}`], env });
    window = await app.firstWindow();
  });

  test.afterAll(async () => {
    await app?.close();
    if (home) await rm(home, { recursive: true, force: true });
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  test('seeds the starter set as .md notes', async () => {
    await expect(window.getByTestId('create-vault')).toBeVisible();
    await window.getByTestId('format-markdown').click();
    await window.getByTestId('create-vault').click();

    await expect(window.getByTestId('vault-name')).toHaveText('SecondBrain', { timeout: 10_000 });
    // The starter content took the vault's format…
    await stat(join(home, 'SecondBrain', 'Welcome.md'));
    await expect(stat(join(home, 'SecondBrain', 'Welcome.note.json'))).rejects.toThrow();
    // …the marker recorded it…
    const marker = JSON.parse(
      await readFile(join(home, 'SecondBrain', '.brain', 'vault.json'), 'utf8'),
    );
    expect(marker.defaultNoteFormat).toBe('markdown');
    // …and the agent guide describes Markdown, not the JSON envelope.
    const guide = await readFile(join(home, 'SecondBrain', 'AGENTS.md'), 'utf8');
    expect(guide).toContain('Markdown-powered vault');
    // The vault opens on real content, not an empty tree. (Scoped to the tree: "Welcome" also
    // appears in the Related panel.)
    await expect(
      window.getByTestId('folder-tree').getByRole('button', { name: 'Welcome' }),
    ).toBeVisible();
  });
});
