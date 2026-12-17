/** One updater for the packaged app, independent of the window and the open vault. */
import { app, BrowserWindow, dialog, autoUpdater as nativeUpdater } from 'electron';
import electronUpdater from 'electron-updater';
import { IPC, type UpdateStatus } from '../shared/ipc';

const { autoUpdater } = electronUpdater;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
let status: UpdateStatus = { state: 'idle' };
let checking: Promise<boolean> | undefined;
let timer: NodeJS.Timeout | undefined;

export function getUpdateStatus(): UpdateStatus {
  return status;
}

function broadcast(next: UpdateStatus): void {
  status = next;
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.updateStatus, next);
}

function failed(error: unknown): void {
  console.error('Auto-update failed', error);
  broadcast({ state: 'idle' });
}

async function check(): Promise<boolean> {
  if (status.state !== 'idle') return true;
  if (checking) return checking;
  checking = (async () => {
    const result = await autoUpdater.checkForUpdates();
    // The download is a separate promise. A network failure can happen after the feed check.
    void result?.downloadPromise?.catch(failed);
    return result !== null;
  })()
    .catch((error) => {
      failed(error);
      return false;
    })
    .finally(() => {
      checking = undefined;
    });
  return checking;
}

export function initAutoUpdate(platform = process.platform): void {
  if (!app.isPackaged || timer) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (info) =>
    broadcast({ state: 'available', version: info.version }),
  );
  // MacUpdater emits update-downloaded when the ZIP is on disk, before Squirrel has
  // verified it or received any macOS authorisation needed to stage the replacement.
  autoUpdater.on('update-downloaded', ({ version }) => {
    broadcast({ state: platform === 'darwin' ? 'preparing' : 'ready', version });
  });
  if (platform === 'darwin') {
    nativeUpdater.on('update-downloaded', () => {
      if (status.state === 'preparing') broadcast({ state: 'ready', version: status.version });
    });
  }
  autoUpdater.on('error', failed);
  autoUpdater.on('update-cancelled', () => broadcast({ state: 'idle' }));

  void check();
  timer = setInterval(() => void check(), CHECK_INTERVAL_MS);
  timer.unref();
  app.once('will-quit', () => clearInterval(timer));
}

/** Only a person choosing Check for Updates should get a dialogue. */
export async function checkForUpdates(): Promise<void> {
  if (!app.isPackaged) return;
  if (!(await check())) {
    await dialog.showMessageBox({
      message: 'Couldn’t check for updates.',
      detail: 'Check your connection and try again later.',
    });
    return;
  }
  if (status.state === 'preparing') {
    await dialog.showMessageBox({
      message: `Preparing Second Brain ${status.version}…`,
      detail: 'If macOS asks for approval, follow the prompt to finish preparing the update.',
    });
    return;
  }
  if (status.state === 'ready') {
    const { response } = await dialog.showMessageBox({
      message: `Second Brain ${status.version} is ready.`,
      buttons: ['Restart to update', 'Later'],
      cancelId: 1,
    });
    if (response === 0) installUpdate();
    return;
  }
  await dialog.showMessageBox({
    message:
      status.state === 'available'
        ? `Downloading Second Brain ${status.version}…`
        : `Second Brain ${app.getVersion()} is up to date.`,
  });
}

export function installUpdate(): void {
  if (app.isPackaged && status.state === 'ready') autoUpdater.quitAndInstall();
}
