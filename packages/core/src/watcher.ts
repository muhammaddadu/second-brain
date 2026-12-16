/**
 * Vault file watcher. Per ADR 0002, every surface watches the vault and refreshes on change, so
 * an external write (agent via CLI/MCP, a git pull, another editor) shows up without a restart.
 * Emits vault-relative POSIX paths; ignores non-content directories ({@link isReservedPath}). Uses chokidar for
 * reliable cross-platform recursive watching behind this thin interface.
 */
import { relative, sep } from 'node:path';
import chokidar from 'chokidar';
import { isIgnoredDirName } from './paths.js';
import type { Vault } from './vault.js';

export type VaultEventType = 'add' | 'change' | 'unlink';

export interface VaultChange {
  type: VaultEventType;
  /** Vault-relative, POSIX-separated path of the file that changed. */
  path: string;
}

export interface VaultWatcher {
  /** Resolves once the underlying watcher has attached and will report subsequent changes. */
  ready: Promise<void>;
  close(): Promise<void>;
}

/** Convert an absolute path under the vault to a vault-relative POSIX path. */
export function toVaultRelative(vaultRoot: string, absPath: string): string {
  return relative(vaultRoot, absPath).split(sep).join('/');
}

/**
 * Whether an absolute path is inside a directory the vault doesn't watch: the reserved
 * `.brain`, or any ignored directory at any depth ({@link isIgnoredDirName} — `.git`,
 * `.obsidian`, `node_modules`, …).
 *
 * The ignore list matters as much for *cost* as for correctness: pointed at a project folder, a
 * recursive watcher on `.git`/`node_modules` burns thousands of file handles and floods the app with
 * events that can never be notes. Kept in step with the tree walk via the shared predicate.
 */
export function isReservedPath(vaultRoot: string, absPath: string): boolean {
  const rel = relative(vaultRoot, absPath);
  if (rel === '' || rel.startsWith('..')) return false;
  return rel.split(sep).some((segment) => segment !== '' && isIgnoredDirName(segment));
}

export interface WatchOptions {
  /**
   * Poll the filesystem instead of relying on native change events. Native events are cheaper and
   * the default, but some filesystems don't emit them reliably — network/virtual mounts, and some
   * CI containers. Turn this on there. `pollInterval` (ms) tunes the polling cadence.
   */
  usePolling?: boolean;
  pollInterval?: number;
}

/** Start watching a vault. Call {@link VaultWatcher.close} to stop. */
export function watchVault(
  vault: Vault,
  onChange: (change: VaultChange) => void,
  options: WatchOptions = {},
): VaultWatcher {
  const watcher = chokidar.watch(vault.root, {
    ignoreInitial: true,
    followSymlinks: false,
    ignored: (path: string) => isReservedPath(vault.root, path),
    ...(options.usePolling ? { usePolling: true, interval: options.pollInterval ?? 50 } : {}),
  });

  const forward = (type: VaultEventType) => (absPath: string) => {
    onChange({ type, path: toVaultRelative(vault.root, absPath) });
  };

  watcher.on('add', forward('add')).on('change', forward('change')).on('unlink', forward('unlink'));
  // Without an 'error' listener chokidar rethrows (e.g. if the vault dir is deleted while open),
  // which would crash the host process. Swallow — the surface refreshes from disk on next read.
  watcher.on('error', () => {});

  const ready = new Promise<void>((resolve) => watcher.once('ready', () => resolve()));

  return { ready, close: () => watcher.close() };
}
