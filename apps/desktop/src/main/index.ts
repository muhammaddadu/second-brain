/**
 * Electron main process and search process supervisor. Owns the app lifecycle (which vault is
 * open, first-run setup) and answers the renderer's IPC by forwarding to @brain/core. The renderer
 * never touches the filesystem — it talks only through the preload bridge (app-architecture.md).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AGENT_MEMORY_FILE,
  addProperty,
  analyzeSpreadsheet,
  convertVault,
  createDatabase,
  createDrawing,
  createFolderWithUniqueName,
  createNote,
  createNoteWithUniqueName,
  DATABASE_FILE,
  defaultNoteExtension,
  hashNote,
  importFileAsNote,
  importSpreadsheetAsDatabase,
  initVault,
  isDrawing,
  isNoteFile,
  isSpreadsheet,
  isVault,
  listDatabases,
  listRows,
  listTree,
  memoryInbox,
  moveFolder,
  moveNote,
  NoteConflictError,
  type NoteFormatId,
  noteExtensionOf,
  ORDER_FILE,
  openVault,
  type PropertyType,
  type ProviderKind,
  type RecallRelatedOptions,
  type RepairResult,
  type ReviewLesson,
  readDatabase,
  readDrawing,
  readEditorNote,
  readRules,
  renameFolder,
  renameNote,
  repairFrontmatter,
  restoreFromTrash,
  reviewLesson,
  saveDrawing,
  scanLocalProviders,
  setDefaultNoteFormat,
  setFolderOrder,
  setMemoryProject,
  setRowProperty,
  syncAgentGuide,
  trashFolder,
  trashNote,
  updateNoteBlocksGuarded,
  updateNoteGuarded,
  type Vault,
  type VaultWatcher,
  watchVault,
  writeRules,
} from '@brain/core';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme } from 'electron';
import type { CollectionAction } from '../shared/collections';
import {
  type Appearance,
  type ConvertVaultOutcome,
  type IndexStatus,
  IPC,
  type ProviderSecretInput,
  type RecentVault,
  type SaveResult,
  type SetTagsResult,
  type SetTitleResult,
  type Settings,
  type StartupState,
  type VaultChangePayload,
  type VaultInfo,
} from '../shared/ipc';
import { APP_SCHEME } from '../shared/route';
import { configureContext, connections } from './agent-context';
import { agentSkillStatus, installAgentSkill, removeAgentSkill } from './agent-skill';
import { appleStatus, summarise } from './apple-summary';
import { nativeDirectory, startBackground, stopBackground } from './background';
import { showBackgroundMenu } from './background-menu';
import { addCliToPath, cliStatus, installCli, removeCli } from './cli-install';
import { LivingCollections } from './collections';
import {
  readConfig,
  readSecret,
  readSettings,
  rememberVault,
  saveSettings,
  writeSecret,
} from './config';
import { useMarkdownWorker } from './markdown-conversion';
import { startSearch } from './search-process';
import { seedStarterVault } from './seed-notes';
import { checkForUpdates, getUpdateStatus, initAutoUpdate, installUpdate } from './updater';

// No spaces in the folder name (shell/path-friendly); the display name stays "Second Brain".
const DEFAULT_VAULT_NAME = 'SecondBrain';
const APP_NAME = 'Second Brain';
const MAX_IMPORT_BYTES = 50 * 1024 * 1024; // reject absurdly large drops with a clear message

const isMac = process.platform === 'darwin';
// Keep Playwright's real renderer running without taking over the user's desktop.
// Installed builds must ignore this switch, even if launched from a test shell.
const backgroundTest = !app.isPackaged && process.env.BRAIN_E2E_BACKGROUND === '1';
if (backgroundTest && isMac) app.setActivationPolicy('accessory');
const isWin = process.platform === 'win32';

// Set the app name before anything reads it, so the macOS menu/About/Quit say "Second Brain",
// not "Electron" (windows-menu-and-app-name.md). productName fixes packaged builds.
app.setName(APP_NAME);

let currentVault: Vault | null = null;
let living: LivingCollections | undefined;
let indexingPaused = false;
let watcher: VaultWatcher | null = null;
let search: ReturnType<typeof startSearch> | null = null;

function requireSearch() {
  if (!search) throw new Error('No vault is open');
  return search;
}

/** Push indexing status to every window so the UI can show progress. */
function pushIndexStatus(status: IndexStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(IPC.indexStatus, status);
  }
}

// --- Vault activation --------------------------------------------------------

function vaultName(vaultPath: string): string {
  return vaultPath.split(/[\\/]/).filter(Boolean).pop() ?? vaultPath;
}

function infoOf(vault: Vault): VaultInfo {
  return { name: vaultName(vault.root), root: vault.root, defaultFormat: vault.defaultFormat };
}

/**
 * The default location for a brand-new vault, de-duplicated so we never reuse a folder. We use the
 * home directory rather than ~/Documents on purpose: Documents (and Desktop) are commonly synced by
 * iCloud Drive, whose sync daemon fights our atomic writes/watcher, can evict files to `.icloud`
 * placeholders, and would sync the SQLite index + WAL (risking corruption). Home root is not synced
 * by default. The owner can still choose any folder via "Open an existing folder…".
 */
function suggestedNewVaultPath(): string {
  const base = process.env.BRAIN_HOME ?? app.getPath('home');
  let candidate = join(base, DEFAULT_VAULT_NAME);
  for (let n = 2; existsSync(candidate); n += 1) {
    candidate = join(base, `${DEFAULT_VAULT_NAME} ${n}`);
  }
  return candidate;
}

/** Open (creating/marking as needed) a vault, (re)start its watcher, and remember it. */
async function activateVault(vaultPath: string, format?: NoteFormatId): Promise<VaultInfo> {
  // initVault records the format for a *new* vault (and detects it for a folder we didn't create,
  // so an existing .md folder opens as a Markdown vault — ADR 0013); it never changes an existing
  // vault's recorded default. It also gitignores .brain/ when the folder is a git repo.
  const marker = await initVault(vaultPath, format ? { defaultFormat: format } : {});
  const vault = openVault(vaultPath, { defaultFormat: marker.defaultNoteFormat });
  if (currentVault?.root !== vault.root) indexingPaused = false;
  const previous = watcher;
  search?.close();
  living?.close();
  currentVault = vault;
  living = new LivingCollections(vault);
  void previous?.close().catch(console.error);
  void syncAgentGuide(vault).catch((error) => console.error('agent guide sync failed', error));
  // Watch immediately. Conflict notifications do not depend on indexing or inference.
  watcher = watchVault(vault, async (change) => {
    if (currentVault !== vault) return;
    let hash: string | undefined;
    if (isNoteFile(change.path) || isDrawing(change.path)) {
      search?.changed(change.path);
      if (change.type !== 'unlink')
        hash = await hashNote(vault, change.path).catch(() => undefined);
    } else {
      const name = change.path.split('/').at(-1);
      if (change.path !== AGENT_MEMORY_FILE && name !== DATABASE_FILE && name !== ORDER_FILE)
        return;
    }
    if (currentVault !== vault) return;
    const payload: VaultChangePayload = {
      type: change.type,
      path: change.path,
      ...(hash ? { hash } : {}),
    };
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.changed, payload);
    }
  });
  search = startSearch(infoOf(vault), watcher.ready, pushIndexStatus, () => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.indexUpdated);
  });
  if (indexingPaused) void search.call('pauseIndexing', true).catch(console.error);
  rememberVault(vault.root);
  return infoOf(vault);
}

function requireVault(): Vault {
  if (!currentVault) throw new Error('no vault is open');
  return currentVault;
}

/** Remembered vaults that still exist and are valid, most-recent first. */
async function validRecentVaults(): Promise<RecentVault[]> {
  const result: RecentVault[] = [];
  for (const path of readConfig().recent) {
    if (await isVault(path)) result.push({ name: vaultName(path), path });
  }
  return result;
}

// --- IPC handlers ------------------------------------------------------------

function registerHandlers(): void {
  ipcMain.handle(IPC.startup, async (): Promise<StartupState> => {
    // Consume any launch-time deep link (e.g. --route=settings) as the initial route.
    const route = pendingRoute ?? undefined;
    pendingRoute = null;
    if (currentVault && !search) {
      if (await isVault(currentVault.root)) await activateVault(currentVault.root);
      else currentVault = null;
    }
    if (currentVault)
      return { mode: 'ready', info: infoOf(currentVault), ...(route ? { route } : {}) };
    const fromEnv = process.env.BRAIN_VAULT;
    if (fromEnv) {
      return { mode: 'ready', info: await activateVault(fromEnv), ...(route ? { route } : {}) };
    }
    // Remember the last vault and reopen it automatically (org/tenant model); the welcome screen
    // only appears on a true first run. Switching later goes through the in-app vault switcher.
    const recent = await validRecentVaults();
    const last = recent[0];
    if (last) {
      return { mode: 'ready', info: await activateVault(last.path), ...(route ? { route } : {}) };
    }
    return { mode: 'setup', recent, suggestedPath: suggestedNewVaultPath() };
  });

  ipcMain.handle(IPC.recentVaults, () => validRecentVaults());

  ipcMain.handle(IPC.getSettings, (): Settings => readSettings());
  ipcMain.handle(IPC.setSettings, async (_event, patch: Partial<Settings>): Promise<Settings> => {
    const saved = saveSettings(patch);
    nativeTheme.themeSource = saved.theme; // fires nativeTheme 'updated' → broadcastAppearance
    applyTranslucency();
    broadcastAppearance();
    // An embedding-config change rebuilds the provider and (re)embeds against the current index —
    // so turning semantic search on/off or changing the model takes effect immediately.
    if (patch.embedding) {
      await search?.refresh();
    }
    return saved;
  });

  ipcMain.handle(IPC.createVault, async (_event, format?: NoteFormatId): Promise<VaultInfo> => {
    const info = await activateVault(suggestedNewVaultPath(), format);
    await seedStarterVault(requireVault());
    return info;
  });

  ipcMain.handle(IPC.pickVault, async (): Promise<VaultInfo | null> => {
    const result = await dialog.showOpenDialog({
      title: 'Open a vault folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    const picked = result.filePaths[0];
    if (result.canceled || !picked) return null;
    return activateVault(picked);
  });

  ipcMain.handle(IPC.openRecent, async (_event, path: string): Promise<VaultInfo | null> => {
    if (!(await isVault(path))) return null;
    return activateVault(path);
  });

  // Note format (ADR 0013). Changing the default only affects notes created *after* it; converting
  // rewrites existing files (originals to trash) and moves the default with them.
  ipcMain.handle(IPC.setDefaultFormat, async (_event, format: NoteFormatId): Promise<VaultInfo> => {
    const vault = requireVault();
    await setDefaultNoteFormat(vault.root, format, vault.now);
    return activateVault(vault.root);
  });

  ipcMain.handle(
    IPC.convertVault,
    async (_event, format: NoteFormatId): Promise<ConvertVaultOutcome> => {
      const vault = requireVault();
      const result = await convertVault(vault, format, (status) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(IPC.convertStatus, status);
        }
      });
      // Every note's path changed, so reopen: fresh watcher, and the index rebuilt from the new
      // files (the old paths are gone). activateVault also refreshes AGENTS.md for the new format.
      const info = await activateVault(vault.root);
      return {
        converted: result.converted.length,
        skipped: result.skipped.length,
        failed: result.failed,
        info,
      };
    },
  );

  ipcMain.handle(IPC.appearance, (): Appearance => currentAppearance());

  function memoryVault(root: string) {
    const vault = requireVault();
    if (vault.root !== root) throw new Error('Vault changed. Reopen Agent memory.');
    return vault;
  }
  ipcMain.handle(IPC.collections, (event, root: string, action: CollectionAction) => {
    const frame = event.senderFrame;
    const dev = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
    const trusted = dev
      ? new URL(frame?.url ?? 'about:blank').origin === new URL(dev).origin
      : frame?.url.split(/[?#]/)[0] ===
        pathToFileURL(join(__dirname, '../renderer/index.html')).href;
    if (!trusted || !living || currentVault?.root !== root || frame !== event.sender.mainFrame)
      throw new Error('Open Living Collections in the active vault.');
    return living.handle(action);
  });
  ipcMain.handle(IPC.memoryInbox, (_event, root: string) => memoryInbox(memoryVault(root)));
  ipcMain.handle(IPC.addMemoryProject, async (_event, root: string) => {
    const vault = memoryVault(root);
    const result = await dialog.showOpenDialog({
      title: 'Enable agent memory for a project',
      buttonLabel: 'Enable memory',
      properties: ['openDirectory'],
    });
    const folder = result.filePaths[0];
    if (result.canceled || !folder) return null;
    if (memoryVault(root) !== vault) throw new Error('Vault changed. Choose the project again.');
    return setMemoryProject(vault, folder, true);
  });
  ipcMain.handle(
    IPC.setMemoryEnabled,
    async (_event, root: string, project: string, enabled: boolean) => {
      await setMemoryProject(memoryVault(root), project, enabled, { existingOnly: true });
    },
  );
  ipcMain.handle(IPC.reviewLesson, (_event, root: string, project: string, review: ReviewLesson) =>
    reviewLesson(memoryVault(root), project, review),
  );
  ipcMain.handle(IPC.vaultInfo, (): VaultInfo => infoOf(requireVault()));
  ipcMain.handle(IPC.vaultTree, () => listTree(requireVault().root));
  ipcMain.handle(IPC.readNote, (_event, path: string) => readEditorNote(requireVault(), path));
  ipcMain.handle(
    IPC.repairFrontmatter,
    async (
      _event,
      path: string,
      header: string,
      hash: string,
      root: string,
    ): Promise<RepairResult> => {
      const vault = requireVault();
      if (vault.root !== root) return { status: 'conflict' };
      return repairFrontmatter(vault, path, header, hash);
    },
  );
  ipcMain.handle(
    IPC.saveBlocks,
    async (_event, path: string, blocks: unknown[], baseHash: string): Promise<SaveResult> => {
      try {
        const hash = await updateNoteBlocksGuarded(requireVault(), path, blocks, baseHash);
        return { status: 'saved', hash };
      } catch (error) {
        if (error instanceof NoteConflictError) return { status: 'conflict' };
        throw error;
      }
    },
  );
  ipcMain.handle(
    IPC.setTags,
    async (_event, path: string, tags: string[], baseHash: string): Promise<SetTagsResult> => {
      const { note, hash } = await updateNoteGuarded(requireVault(), path, { tags }, baseHash);
      return { tags: note.meta.tags ?? [], hash };
    },
  );
  ipcMain.handle(
    IPC.setTitle,
    async (_event, path: string, title: string, baseHash: string): Promise<SetTitleResult> => {
      const saved = await updateNoteGuarded(requireVault(), path, { title }, baseHash);
      return { path: saved.path, hash: saved.hash, title: title.trim() };
    },
  );
  ipcMain.handle(IPC.newDrawing, (_event, folder: string) => createDrawing(requireVault(), folder));
  ipcMain.handle(IPC.readDrawing, (_event, path: string) => readDrawing(requireVault(), path));
  ipcMain.handle(
    IPC.saveDrawing,
    async (_event, path: string, raw: string, hash: string, root: string) => {
      const vault = requireVault();
      if (vault.root !== root) throw new Error('Vault changed.');
      try {
        return { path, hash: await saveDrawing(vault, path, raw, hash) };
      } catch (error) {
        if (!(error instanceof NoteConflictError)) throw error;
        const copy = await createDrawing(vault, '', raw);
        return { path: copy, hash: await hashNote(vault, copy) };
      }
    },
  );
  ipcMain.handle(IPC.newNote, (_event, folder: string) =>
    createNoteWithUniqueName(requireVault(), folder, 'Untitled'),
  );
  ipcMain.handle(IPC.newFolder, (_event, parent: string, base?: string) =>
    createFolderWithUniqueName(requireVault(), parent, base ?? 'New folder'),
  );
  ipcMain.handle(IPC.rename, (_event, path: string, newName: string) =>
    renameNote(requireVault(), path, newName),
  );
  ipcMain.handle(IPC.move, async (_event, fromPath: string, toPath: string) => {
    await moveNote(requireVault(), fromPath, toPath);
  });
  ipcMain.handle(IPC.trash, (_event, path: string) => trashNote(requireVault(), path));
  ipcMain.handle(IPC.renameFolder, (_event, path: string, newName: string) =>
    renameFolder(requireVault(), path, newName),
  );
  ipcMain.handle(IPC.moveFolder, async (_event, fromPath: string, toPath: string) => {
    await moveFolder(requireVault(), fromPath, toPath);
  });
  ipcMain.handle(IPC.trashFolder, (_event, path: string) => trashFolder(requireVault(), path));
  ipcMain.handle(IPC.restoreFromTrash, async (_event, trashPath: string, toPath: string) => {
    await restoreFromTrash(requireVault(), trashPath, toPath);
  });
  ipcMain.handle(IPC.setOrder, async (_event, folder: string, orderedNames: string[]) => {
    await setFolderOrder(requireVault(), folder, orderedNames);
  });
  ipcMain.handle(IPC.resolveLink, (_event, target: string) =>
    requireSearch().call('resolveLink', target),
  );
  ipcMain.handle(IPC.backlinks, (_event, path: string) => requireSearch().call('backlinks', path));
  ipcMain.handle(IPC.noteRefs, () => requireSearch().call('noteRefs'));
  ipcMain.handle(IPC.createNoteFromLink, async (_event, target: string) => {
    const vault = requireVault();
    const trimmed = target.trim().replace(/^\.?\//, '');
    const ext = noteExtensionOf(trimmed);
    const clean = ext ? trimmed.slice(0, -ext.length) : trimmed;
    // A link never names a format, so the note the app creates for it takes the vault's own.
    const relPath = `${clean}${ext ?? defaultNoteExtension(vault)}`;
    const title = clean.split('/').pop() ?? clean;
    await createNote(vault, relPath, { title });
    return relPath;
  });
  ipcMain.handle(
    IPC.analyzeImport,
    async (_event, files: Array<{ name: string; data: Uint8Array }>) =>
      Promise.all(
        files.map(async (f) => {
          if (!isSpreadsheet(f.name)) {
            return {
              name: f.name,
              spreadsheet: false,
              recommendation: 'note' as const,
              reason: '',
            };
          }
          const a = await analyzeSpreadsheet(f.name, f.data);
          return {
            name: f.name,
            spreadsheet: true,
            recommendation: a.recommendation,
            reason: a.reason,
          };
        }),
      ),
  );
  ipcMain.handle(
    IPC.importFiles,
    async (
      _event,
      folder: string,
      files: Array<{ name: string; data: Uint8Array; as?: 'database' | 'note' }>,
    ) => {
      const vault = requireVault();
      const pushImport = (status: {
        state: 'idle' | 'importing';
        done: number;
        total: number;
        label: string;
      }) => {
        for (const win of BrowserWindow.getAllWindows())
          win.webContents.send(IPC.importStatus, status);
      };
      // Pause the (expensive) embedding pass during a bulk import; resume once, at the end.
      const active = requireSearch();
      void active.call('importing', true).catch(console.error);
      const results = [];
      try {
        for (let i = 0; i < files.length; i += 1) {
          const file = files[i];
          if (!file) continue;
          if (file.data.length > MAX_IMPORT_BYTES) {
            results.push({
              ok: false as const,
              file: file.name,
              reason: 'File is too large (over 50 MB).',
            });
            continue;
          }
          const label = `${files.length > 1 ? `(${i + 1}/${files.length}) ` : ''}${file.name}`;
          pushImport({ state: 'importing', done: 0, total: 0, label });
          if (file.as === 'database' && isSpreadsheet(file.name)) {
            const r = await importSpreadsheetAsDatabase(vault, folder, file.name, file.data, (p) =>
              pushImport({
                state: 'importing',
                done: p.done,
                total: p.total,
                label: `${label} — ${p.label}`,
              }),
            );
            results.push({ ok: true as const, path: r.path, title: file.name });
          } else {
            results.push(await importFileAsNote(vault, folder, file.name, file.data));
          }
        }
      } finally {
        pushImport({ state: 'idle', done: 0, total: 0, label: '' });
        void active.call('importing', false).catch(console.error);
      }
      return results;
    },
  );
  ipcMain.handle(IPC.search, (_event, query: string, limit?: number) =>
    requireSearch().call('search', query, limit),
  );
  ipcMain.handle(IPC.appleStatus, appleStatus);
  ipcMain.handle(IPC.summarise, (_event, hits) => summarise(hits));
  ipcMain.handle(IPC.keywordSearch, (_event, query: string, limit?: number) =>
    requireSearch().call('keywordSearch', query, limit),
  );
  // Databases (E8) — one-line forwards into core.
  ipcMain.handle(IPC.getDatabase, (_event, folder: string) => readDatabase(requireVault(), folder));
  ipcMain.handle(IPC.createDatabase, (_event, folder: string) =>
    createDatabase(requireVault(), folder),
  );
  ipcMain.handle(
    IPC.addProperty,
    async (_event, folder: string, name: string, type: PropertyType, options?: string[]) => {
      await addProperty(requireVault(), folder, { name, type, ...(options ? { options } : {}) });
      return readDatabase(requireVault(), folder);
    },
  );
  ipcMain.handle(
    IPC.setRowProperty,
    (_event, folder: string, path: string, propertyId: string, value: unknown) =>
      setRowProperty(requireVault(), folder, path, propertyId, value),
  );
  ipcMain.handle(IPC.listRows, (_event, folder: string) => listRows(requireVault(), folder));
  ipcMain.handle(IPC.listDatabases, () => listDatabases(requireVault()));

  ipcMain.handle(IPC.graph, (_event, threshold?: number) =>
    requireSearch().call('graph', threshold),
  );
  ipcMain.handle(IPC.recall, (_event, path: string, options?: RecallRelatedOptions) =>
    requireSearch().call('recall', path, options),
  );
  ipcMain.handle(IPC.scanProviders, () => scanLocalProviders());
  ipcMain.handle(IPC.listModels, async (_event, kind: ProviderKind) =>
    requireSearch().call('listModels', kind, await readSecret(kind)),
  );
  ipcMain.handle(IPC.testProvider, () => requireSearch().call('testProvider'));
  ipcMain.handle(
    IPC.setEmbeddingSecret,
    async (_event, kind: ProviderKind, secret: ProviderSecretInput) => {
      await writeSecret(kind, secret);
      await search?.refresh();
    },
  );
  ipcMain.handle(IPC.hasEmbeddingSecret, (_event, kind: ProviderKind) =>
    Boolean(readConfig().secrets[kind]),
  );
  ipcMain.handle(IPC.rebuildIndex, () => requireSearch().call('rebuildIndex'));
  ipcMain.handle(IPC.clearSemanticIndex, () => requireSearch().call('clearSemanticIndex'));
  ipcMain.handle(IPC.indexStats, () => requireSearch().call('indexStats'));
  ipcMain.handle(IPC.pauseIndexing, (_event, paused: boolean) => {
    indexingPaused = paused;
    return requireSearch().call('pauseIndexing', paused);
  });
  ipcMain.handle(IPC.builtinModelReady, () => requireSearch().call('builtinModelReady'));
  ipcMain.handle(IPC.downloadBuiltinModel, () => requireSearch().call('downloadBuiltinModel'));

  // Global agent skill (ADR 0009).
  ipcMain.handle(IPC.connections, () => connections(requireVault().root));
  ipcMain.handle(IPC.configureContext, (_event, client, mode) =>
    configureContext(client, requireVault().root, mode),
  );
  ipcMain.handle(IPC.agentSkillStatus, () => agentSkillStatus());
  ipcMain.handle(IPC.installAgentSkill, (_event, id: string) => installAgentSkill(id));
  ipcMain.handle(IPC.removeAgentSkill, (_event, id: string) => removeAgentSkill(id));
  ipcMain.handle(IPC.getUpdateStatus, () => getUpdateStatus());
  ipcMain.handle(IPC.checkForUpdates, () => checkForUpdates());
  ipcMain.handle(IPC.installUpdate, () => installUpdate());
  ipcMain.handle(IPC.cliStatus, () => cliStatus());
  ipcMain.handle(IPC.installCli, () => installCli());
  ipcMain.handle(IPC.addCliToPath, () => addCliToPath());
  ipcMain.handle(IPC.removeCli, () => removeCli());
  ipcMain.handle(IPC.getRules, () => readRules(requireVault()));
  ipcMain.handle(IPC.setRules, (_event, text: string) => writeRules(requireVault(), text));
}

// --- Appearance (native theme + translucency) --------------------------------

const OPAQUE_BG = { light: '#f6f1e7', dark: '#1a1815' } as const;

/** Whether a real OS translucency effect is active (and not suppressed by accessibility/override). */
function translucencyActive(): boolean {
  if (process.env.BRAIN_NO_VIBRANCY) return false; // opaque override (tests, screenshots)
  if (readSettings().reduceTransparency) return false; // user preference
  if (nativeTheme.prefersReducedTransparency) return false; // OS accessibility
  return isMac || isWin; // macOS vibrancy / Windows Mica; degrades to opaque elsewhere
}

/** Apply the current translucency preference to open windows live (no relaunch needed). */
function applyTranslucency(): void {
  const active = translucencyActive();
  const bg = OPAQUE_BG[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];
  for (const win of BrowserWindow.getAllWindows()) {
    if (isMac) win.setVibrancy(active ? 'sidebar' : null);
    else if (isWin) win.setBackgroundMaterial(active ? 'mica' : 'none');
    if (!active) win.setBackgroundColor(bg);
  }
}

function currentAppearance(): Appearance {
  return {
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    translucent: translucencyActive(),
    platform: isMac ? 'darwin' : isWin ? 'win32' : 'linux',
  };
}

function broadcastAppearance(): void {
  const appearance = currentAppearance();
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(IPC.appearanceChanged, appearance);
  }
}

/** Platform- and accessibility-aware window options: vibrancy/Mica when available, else opaque. */
function windowEffectOptions(): Electron.BrowserWindowConstructorOptions {
  const dark = nativeTheme.shouldUseDarkColors;
  const translucent = translucencyActive();
  if (isMac) {
    return translucent
      ? {
          vibrancy: 'sidebar',
          visualEffectState: 'followWindow',
          backgroundColor: '#00000000', // let the vibrancy show through
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 16, y: 18 },
        }
      : {
          backgroundColor: OPAQUE_BG[dark ? 'dark' : 'light'],
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 16, y: 18 },
        };
  }
  if (isWin) {
    return {
      ...(translucent ? { backgroundMaterial: 'mica' } : {}),
      backgroundColor: OPAQUE_BG[dark ? 'dark' : 'light'],
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: dark ? '#d8d0c2' : '#4a4438',
        height: 44,
      },
    };
  }
  return { backgroundColor: OPAQUE_BG[dark ? 'dark' : 'light'] }; // Linux/other: opaque, native frame
}

// --- Application menu (fixes the "Electron" app-name label) -------------------

function buildAppMenu(): void {
  const updates = {
    label: 'Check for Updates…',
    enabled: app.isPackaged,
    click: () => void checkForUpdates(),
  };
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              updates,
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          } satisfies Electron.MenuItemConstructorOptions,
        ]
      : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    ...(!isMac ? [{ label: 'Help', submenu: [updates] }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// --- Deep links / open-to-page (secondbrain://…, --route=…) ------------------

let pendingRoute: string | null = null;

/** Pull a route URL from argv: `--route=<url>` or a `secondbrain://…` argument. */
function extractRouteArg(argv: string[]): string | null {
  for (const arg of argv) {
    if (arg.startsWith('--route=')) return arg.slice('--route='.length);
    if (arg.startsWith(`${APP_SCHEME}://`)) return arg;
  }
  return null;
}

/** Send a route to open windows, or hold it until one exists. */
function navigateTo(routeUrl: string): void {
  const windows = BrowserWindow.getAllWindows();
  if (windows.length === 0) {
    pendingRoute = routeUrl;
    if (closeMenu) createWindow();
    return;
  }
  for (const win of windows) win.webContents.send(IPC.navigate, routeUrl);
}

if (app.isPackaged) {
  app.setAsDefaultProtocolClient(APP_SCHEME);
  if (!isMac) {
    if (!app.requestSingleInstanceLock()) app.quit();
    app.on('second-instance', (_event, args) => {
      const url = extractRouteArg(args);
      if (url) navigateTo(url);
      const first = BrowserWindow.getAllWindows()[0];
      if (first?.isMinimized()) first.restore();
      first?.show();
    });
  }
}
app.on('open-url', (event, url) => {
  // macOS delivers `secondbrain://…` here (and to the already-running instance).
  event.preventDefault();
  navigateTo(url);
});

/**
 * In development the app runs from the raw Electron binary, so it shows Electron's own icon (and, on
 * macOS, "Electron" as the dock label). Packaged builds get the real icon + productName from
 * electron-builder; here we load the source icon so at least the icon is ours while developing.
 * Returns null when packaged or the file is missing. (`__dirname` is `out/main` at runtime.)
 */
function devIcon(): Electron.NativeImage | null {
  if (app.isPackaged) return null;
  const img = nativeImage.createFromPath(join(__dirname, '../../build/icon.png'));
  return img.isEmpty() ? null : img;
}

let closeMenu: (() => void) | undefined;

function leaveMenuBar() {
  if (!closeMenu) return;
  closeMenu();
  closeMenu = undefined;
  app.setActivationPolicy('regular');
}

function enterMenuBar() {
  if (closeMenu) return;
  closeMenu = showBackgroundMenu(nativeDirectory(), {
    ready: () => app.setActivationPolicy('accessory'),
    open: createWindow,
    quit() {
      stopBackground();
      app.quit();
    },
    // Keep the editor reachable in the Dock if the accessory cannot start.
    unavailable: leaveMenuBar,
  });
}

function createWindow(): void {
  leaveMenuBar();
  stopBackground();
  const icon = devIcon();
  const window = new BrowserWindow({
    width: 1160,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: APP_NAME,
    ...(icon ? { icon } : {}), // Windows/Linux window + taskbar icon in dev
    ...windowEffectOptions(),
    webPreferences: {
      // electron-vite emits the preload as ESM (.mjs) in this "type": "module" package.
      preload: join(__dirname, '../preload/index.mjs'),
      backgroundThrottling: !backgroundTest,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (!backgroundTest) window.once('ready-to-show', () => window.show());

  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void window.loadURL(devUrl);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(() => {
  nativeTheme.themeSource = readSettings().theme; // apply the saved theme preference before painting
  // macOS dock icon in development (packaged builds use the bundle's icns). The dock *label* stays
  // "Electron" in dev — it's the Electron.app bundle — but is correct ("Second Brain") when packaged.
  const icon = devIcon();
  if (icon && process.platform === 'darwin') app.dock?.setIcon(icon);
  pendingRoute ??= extractRouteArg(process.argv); // open-to-page from launch args (CLI/deep link)
  useMarkdownWorker();
  registerHandlers();
  setInterval(() => void living?.tick(), 15000).unref();
  buildAppMenu();
  createWindow();
  initAutoUpdate(); // packaged builds: check this env's channel for a newer release
  // Push live appearance updates when the OS theme or transparency preference changes.
  nativeTheme.on('updated', broadcastAppearance);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Closing the last window and quitting take different paths on macOS. Hand over only once.
function leaveEditor() {
  if (!search) return;
  search.close();
  search = null;
  void watcher?.close();
  watcher = null;
  if (currentVault && !indexingPaused) startBackground(currentVault.root);
}

app.on('window-all-closed', () => {
  leaveEditor();
  if (isMac && backgroundTest) return; // Do not start the native menu helper in hidden runs.
  if (isMac) enterMenuBar();
  else app.quit();
});
app.on('will-quit', () => {
  living?.close();
  closeMenu?.();
  leaveEditor();
});
