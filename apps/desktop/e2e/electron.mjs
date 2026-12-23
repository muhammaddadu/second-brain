// Use one disposable macOS launcher per test worker. Electron's main script runs
// after Launch Services has already registered the application in the Dock.
import { execFileSync } from 'node:child_process';
import { constants, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from '@playwright/test';

let executable;
function hiddenLauncher() {
  if (executable) return executable;
  const directory = mkdtempSync(join(tmpdir(), 'brain-playwright-'));
  process.once('exit', () => rmSync(directory, { recursive: true, force: true }));
  const bundle = join(directory, 'Electron.app');
  const binary = createRequire(import.meta.url)('electron');
  cpSync(resolve(binary, '../../..'), bundle, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
  });
  execFileSync('/usr/bin/plutil', [
    '-replace',
    'LSUIElement',
    '-bool',
    'true',
    join(bundle, 'Contents/Info.plist'),
  ]);
  executable = join(bundle, 'Contents/MacOS/Electron');
  return executable;
}

export const electron = {
  /** @param {NonNullable<Parameters<typeof _electron.launch>[0]>} options */
  launch(options) {
    if (process.platform !== 'darwin' || options.env?.BRAIN_E2E_BACKGROUND !== '1')
      return _electron.launch(options);
    return _electron.launch({ ...options, executablePath: hiddenLauncher() });
  },
};
