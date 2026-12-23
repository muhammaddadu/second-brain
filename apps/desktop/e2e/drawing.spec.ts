import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { electron } from './electron.mjs';

const run = promisify(execFile);
const main = fileURLToPath(new URL('../out/main/index.js', import.meta.url));

test('an offline drawing round-trips, shares search with agents and keeps both sides of a conflict', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brain-canvas-'));
  const root = join(dir, 'vault');
  const profile = join(dir, 'profile');
  const file = join(root, 'Plan.excalidraw');
  await mkdir(root);
  await writeFile(join(root, 'Example.md'), 'Maple Valley');
  const env = {
    ...process.env,
    BRAIN_VAULT: root,
    BRAIN_DESKTOP_PROFILE: profile,
    BRAIN_EMBED: 'off',
  };
  const app = await electron.launch({ args: [main, `--user-data-dir=${profile}`], env });
  try {
    const page = await app.firstWindow();
    const remoteFonts: string[] = [];
    page.on('console', (msg) => {
      if (msg.text().includes('Loading the font')) remoteFonts.push(msg.text());
    });
    await page.getByTestId('new-drawing').click();
    const rename = page.getByRole('textbox', { name: 'Rename' });
    await rename.fill('Plan');
    await rename.press('Enter');
    await expect(
      page.getByTestId('drawing-editor').getByText('Plan', { exact: true }),
    ).toBeVisible();
    const canvas = page.locator('canvas.excalidraw__canvas.interactive');
    async function label(text: string) {
      await canvas.dblclick({ position: { x: 420, y: 270 } });
      await expect(page.locator('textarea.excalidraw-wysiwyg')).toBeVisible();
      await page.keyboard.type(text);
      await page.keyboard.press('Escape');
    }
    await label('Maple River');
    await expect.poll(() => readFile(file, 'utf8')).toContain('Maple River');
    const stored = await readFile(file, 'utf8');
    await expect
      .poll(() => page.evaluate(async () => (await window.vault.search('Maple')).length))
      .toBe(2);
    const desktop = await page.evaluate(() => window.vault.search('Maple'));
    const withoutMarkup = desktop.map((h) => ({
      ...h,
      snippet: h.snippet.replace(/[\uE000\uE001]/g, ''),
    }));
    const cli = await run(
      process.execPath,
      ['../../packages/cli/dist/cli.js', 'search', 'Maple', '--json'],
      { env },
    );
    const mcp = await run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
     import {loadVault} from '@brain/core';
     import {VAULT_TOOLS} from '../../packages/mcp/dist/tools.js';
     const vault=await loadVault(process.env.BRAIN_VAULT);
     console.log(await VAULT_TOOLS.find(t=>t.name==='search').handler(vault,{query:'Maple'}));
   `,
      ],
      { env },
    );
    expect(JSON.parse(cli.stdout)).toEqual(withoutMarkup);
    expect(JSON.parse(mcp.stdout)).toEqual(withoutMarkup);
    await page.getByRole('button', { name: 'Example', exact: true }).click();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await expect(canvas).toBeVisible();
    expect(await readFile(file, 'utf8')).toBe(stored);
    const external = stored.replaceAll('Maple River', 'External change');
    await writeFile(file, external);
    await expect(page.getByText('Reload', { exact: true })).toBeVisible();
    await label('Local change');
    await expect
      .poll(() => readFile(join(root, 'Recovered drawing.excalidraw'), 'utf8').catch(() => ''))
      .toContain('Local change');
    expect(await readFile(file, 'utf8')).toBe(external);
    expect(remoteFonts).toEqual([]);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
