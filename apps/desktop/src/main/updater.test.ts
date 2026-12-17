import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const interval = 6 * 60 * 60 * 1000;
const version = { version: '1.2.3' };

async function setup(packaged = true) {
  const app = Object.assign(new EventEmitter(), {
    isPackaged: packaged,
    getVersion: () => '1.2.2',
  });
  const native = new EventEmitter();
  const feed = Object.assign(new EventEmitter(), {
    checkForUpdates: vi.fn(async (): Promise<{ downloadPromise?: Promise<string[]> }> => ({})),
    quitAndInstall: vi.fn(),
    autoInstallOnAppQuit: false,
    autoDownload: false,
  });
  const message = vi.fn(async () => ({ response: 1 }));
  vi.doMock('electron', () => ({
    app,
    autoUpdater: native,
    BrowserWindow: { getAllWindows: () => [] },
    dialog: { showMessageBox: message },
  }));
  vi.doMock('electron-updater', () => ({ default: { autoUpdater: feed } }));
  return { app, native, feed, message, ...(await import('./updater')) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock('electron');
  vi.doUnmock('electron-updater');
});

it('checks at launch and every six hours even without a window, stopping on quit', async () => {
  const u = await setup();
  u.initAutoUpdate();
  u.initAutoUpdate();
  expect(u.feed.autoDownload).toBe(true);
  expect(u.feed.autoInstallOnAppQuit).toBe(true);
  expect(u.feed.checkForUpdates).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(interval);
  expect(u.feed.checkForUpdates).toHaveBeenCalledTimes(2);
  u.app.emit('will-quit');
  await vi.advanceTimersByTimeAsync(interval);
  expect(u.feed.checkForUpdates).toHaveBeenCalledTimes(2);
  expect(u.message).not.toHaveBeenCalled();
});

it('picks up a new release on the next scheduled check without restarting or prompting', async () => {
  const u = await setup();
  u.initAutoUpdate('darwin');
  await vi.advanceTimersByTimeAsync(interval - 1);
  expect(u.feed.checkForUpdates).toHaveBeenCalledOnce();
  expect(u.getUpdateStatus()).toEqual({ state: 'idle' });

  u.feed.checkForUpdates.mockImplementationOnce(async () => {
    u.feed.emit('update-available', version);
    u.feed.emit('update-downloaded', version);
    u.native.emit('update-downloaded');
    return {};
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(u.getUpdateStatus()).toEqual({ state: 'ready', ...version });
  await vi.advanceTimersByTimeAsync(interval);
  expect(u.feed.checkForUpdates).toHaveBeenCalledTimes(2);
  expect(u.feed.quitAndInstall).not.toHaveBeenCalled();
  expect(u.message).not.toHaveBeenCalled();
});

it('does not start an updater or a timer in development', async () => {
  const u = await setup(false);
  u.initAutoUpdate();
  await u.checkForUpdates();
  expect(vi.getTimerCount()).toBe(0);
  expect(u.feed.checkForUpdates).not.toHaveBeenCalled();
  expect(u.message).not.toHaveBeenCalled();
});

it('waits for native staging on macOS and remembers readiness for a reopened window', async () => {
  const u = await setup();
  u.initAutoUpdate('darwin');
  u.feed.emit('update-available', version);
  u.feed.emit('update-downloaded', version);
  expect(u.getUpdateStatus()).toEqual({ state: 'preparing', ...version });
  u.installUpdate();
  expect(u.feed.quitAndInstall).not.toHaveBeenCalled();
  u.native.emit('update-downloaded');
  expect(u.getUpdateStatus()).toEqual({ state: 'ready', ...version });
  await vi.advanceTimersByTimeAsync(interval);
  await u.checkForUpdates();
  expect(u.feed.checkForUpdates).toHaveBeenCalledOnce();
  expect(u.feed.quitAndInstall).not.toHaveBeenCalled();
  u.installUpdate();
  expect(u.feed.quitAndInstall).toHaveBeenCalledOnce();
});

it('keeps only one download active and retries after cancellation', async () => {
  const u = await setup();
  u.initAutoUpdate('win32');
  u.feed.emit('update-available', version);
  await vi.advanceTimersByTimeAsync(interval);
  expect(u.feed.checkForUpdates).toHaveBeenCalledOnce();
  u.feed.emit('update-cancelled');
  await vi.advanceTimersByTimeAsync(interval);
  expect(u.feed.checkForUpdates).toHaveBeenCalledTimes(2);
  u.feed.emit('update-downloaded', version);
  expect(u.getUpdateStatus()).toEqual({ state: 'ready', ...version });
});

it('handles a rejected download separately from the feed check', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const u = await setup();
  const downloadPromise = new Promise<string[]>((_, reject) => {
    setTimeout(() => reject(new Error('offline')), 1000);
  });
  u.feed.checkForUpdates.mockResolvedValueOnce({ downloadPromise });
  u.initAutoUpdate();
  u.feed.emit('update-available', version);
  await vi.advanceTimersByTimeAsync(interval);
  expect(u.feed.checkForUpdates).toHaveBeenCalledTimes(2);
  expect(u.message).not.toHaveBeenCalled();
});

it('shares an in-flight check with the menu and distinguishes offline from current', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const u = await setup();
  u.feed.checkForUpdates.mockRejectedValueOnce(new Error('offline'));
  u.initAutoUpdate();
  await u.checkForUpdates();
  expect(u.feed.checkForUpdates).toHaveBeenCalledOnce();
  expect(u.message).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'Couldn’t check for updates.' }),
  );
  await u.checkForUpdates();
  expect(u.message).toHaveBeenLastCalledWith({ message: 'Second Brain 1.2.2 is up to date.' });
});
