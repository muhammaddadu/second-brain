import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { electron } from './electron.mjs';

const mainEntry = fileURLToPath(new URL('../out/main/index.js', import.meta.url));

test('opening after offline deletes and live file bursts keeps the main process responsive', async () => {
  test.setTimeout(60000);
  const dir = await mkdtemp(join(tmpdir(), 'brain-background-'));
  const root = join(dir, 'notes');
  const batch = join(root, 'batch');
  const launch = () =>
    electron.launch({
      args: [mainEntry, `--user-data-dir=${join(dir, 'profile')}`],
      env: { ...process.env, BRAIN_VAULT: root },
    });
  const paths = Array.from({ length: 80 }, (_, i) => join(batch, `file-${i}.md`));
  await mkdir(batch, { recursive: true });
  await writeFile(join(root, 'keep.md'), 'persistent');
  await Promise.all(paths.map((path) => writeFile(path, 'removedword')));
  let app = await launch();
  try {
    const first = await app.firstWindow();
    await expect(first.getByTestId('vault-name')).toBeVisible();
    await expect
      .poll(
        () => first.evaluate(async () => (await window.vault.search('removedword', 100)).length),
        { timeout: 10000 },
      )
      .toBe(paths.length);
    await app.close();
    await rm(batch, { recursive: true });
    app = await launch();
    // Time the main event loop itself, independent of renderer paint and Playwright transport.
    const probe = () =>
      app.evaluate(async () => {
        let last = performance.now();
        let worst = 0;
        const timer = setInterval(() => {
          const now = performance.now();
          worst = Math.max(worst, now - last);
          last = now;
        }, 10);
        await new Promise((resolve) => setTimeout(resolve, 2500));
        clearInterval(timer);
        return Math.round(Math.max(worst, performance.now() - last));
      });
    const reopening = probe();
    const page = await app.firstWindow();
    await expect(page.getByTestId('vault-name')).toBeVisible();
    const openGap = await reopening;
    await expect.poll(() => page.evaluate(() => window.vault.search('removedword'))).toEqual([]);
    const live = probe();
    await Promise.all(
      paths.slice(0, 20).map((_, i) => writeFile(join(root, `new-${i}.md`), 'addedword')),
    );
    const liveGap = await live;
    console.log({ openGap, liveGap });
    expect(Math.max(openGap, liveGap)).toBeLessThan(500);
    await expect
      .poll(() => page.evaluate(async () => (await window.vault.search('addedword', 100)).length), {
        timeout: 10000,
      })
      .toBe(20);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a stalled provider does not hold up file changes or keyword search, and restart reuses vectors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brain-embedding-'));
  const root = join(dir, 'vault');
  const note = join(root, 'sample.md');
  await mkdir(root);
  await writeFile(note, 'firstrevision');
  const calls: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const data of req) body += data;
    calls.push(body);
    await gate;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ embedding: [1, 0] }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const launch = () =>
    electron.launch({
      args: [mainEntry, `--user-data-dir=${join(dir, 'profile')}`],
      env: { ...process.env, BRAIN_VAULT: root },
    });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('vault-name')).toBeVisible();
    await page.evaluate(
      (baseUrl) =>
        window.vault.setSettings({
          embedding: {
            enabled: true,
            kind: 'ollama',
            configs: { ollama: { kind: 'ollama', model: 'fixture', baseUrl } },
          },
        }),
      `http://127.0.0.1:${address.port}/v1`,
    );
    await expect.poll(() => calls[0]).toContain('firstrevision');
    await writeFile(note, 'secondrevision');
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await window.vault.keywordSearch('secondrevision')).hits[0]?.path,
        ),
      )
      .toBe('sample.md');
    await page.getByTestId('search-button').click();
    const input = page.getByTestId('search-input');
    await input.pressSequentially('secondrevision', { delay: 10 });
    await expect(input).toHaveValue('secondrevision');
    await expect(page.getByRole('dialog').getByText('sample', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.vault.pauseIndexing(true));
    release();
    await page.evaluate(() => window.vault.pauseIndexing(false));
    await expect
      .poll(() => page.evaluate(async () => (await window.vault.indexStats()).embedded))
      .toBe(1);
    const documents = () => calls.filter((body) => body.includes('revision'));
    expect(documents().at(-1)).toContain('secondrevision');
    const count = calls.length;
    await app.close();
    app = await launch();
    const next = await app.firstWindow();
    await expect(next.getByTestId('vault-name')).toBeVisible();
    await expect
      .poll(() => next.evaluate(async () => (await window.vault.indexStats()).embedded))
      .toBe(1);
    expect(calls).toHaveLength(count);
  } finally {
    release();
    server.close();
    server.closeAllConnections();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('macOS moves the closed editor out of the Dock and reopens the same vault', async () => {
  test.skip(process.platform !== 'darwin');
  test.skip(
    process.env.BRAIN_E2E_BACKGROUND === '1',
    'A real Dock and menu-bar transition requires BRAIN_E2E_HEADED=1.',
  );
  const dir = await mkdtemp(join(tmpdir(), 'brain-menu-'));
  const root = join(dir, 'vault');
  await mkdir(root);
  await writeFile(join(root, 'check.md'), 'menubarreopen');
  const app = await electron.launch({
    args: [mainEntry, `--user-data-dir=${join(dir, 'profile')}`],
    env: { ...process.env, BRAIN_VAULT: root },
  });
  try {
    const dockVisible = () => app.evaluate(({ app }) => app.dock?.isVisible());
    let page = await app.firstWindow();
    for (let i = 0; i < 2; i++) {
      await expect(page.getByTestId('vault-name')).toBeVisible();
      await expect.poll(dockVisible).toBe(true);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
      await expect.poll(dockVisible).toBe(false);
      const reopened = app.waitForEvent('window');
      await app.evaluate(({ app }) => app.emit('activate'));
      page = await reopened;
      await expect(page.getByTestId('vault-name')).toBeVisible();
      await expect.poll(dockVisible).toBe(true);
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await window.vault.keywordSearch('menubarreopen')).hits[0]?.path,
          ),
        )
        .toBe('check.md');
    }
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
