import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { bridgeBinary } from './bridge-transport.js';
import { buildToolsPresent } from './runtime.js';
import { type Bridge, bridgeStatus } from './sources.js';

type Indicator =
  | 'connected'
  | 'unpaired'
  | 'paired'
  | 'unverified'
  | 'offline'
  | 'ambiguous'
  | 'missing'
  | 'managed';
export type Readiness = {
  whatsapp: Indicator | 'checking';
  managed: boolean;
  build: boolean;
  outlook: 'saved' | 'installed' | 'missing';
};
type Result = { whatsapp: Indicator; bridge?: Bridge };
type Options = {
  home: string;
  managedDirectory: string;
  running: Bridge | undefined;
  saved: string[];
  outlookFile: string;
  outlookOnly?: boolean;
};
type Health = (bridge: Bridge) => Promise<{ connected: boolean; paired: boolean }>;

async function regular(path: string, owned = false) {
  try {
    const info = await lstat(path);
    return (
      info.isFile() &&
      info.size > 0 &&
      (!owned ||
        (info.nlink === 1 &&
          (process.platform === 'win32' ||
            (info.uid === process.getuid?.() && !(info.mode & 0o022)))))
    );
  } catch {
    return false;
  }
}

/** Bounded well-known paths and previously approved folders only. Never follow hints from vault files or execute a configured command. */
export function bridgeFolders(home: string) {
  return [
    'Developer/Tools',
    'Developer',
    'Tools',
    'Documents/GitHub',
    'Developer/GitHub',
    'source/repos',
    '.local/share',
    '',
  ].map((prefix) => join(home, prefix, 'whatsapp-mcp', 'whatsapp-bridge'));
}
async function candidate(directory: string) {
  if (!isAbsolute(directory) || directory.startsWith('\\\\') || directory.startsWith('//'))
    return false;
  try {
    const folder = await lstat(directory);
    if (!folder.isDirectory() || relative(directory, await realpath(directory)) !== '')
      return false;
    if (process.platform !== 'win32' && (folder.uid !== process.getuid?.() || folder.mode & 0o022))
      return false;
    return regular(join(directory, bridgeBinary), true);
  } catch {
    return false;
  }
}

async function outlookInstalled(home: string) {
  const paths =
    process.platform === 'darwin'
      ? [
          '/Applications/Microsoft Outlook.app',
          join(home, 'Applications', 'Microsoft Outlook.app'),
        ].map((path) => join(path, 'Contents/MacOS/Microsoft Outlook'))
      : process.platform === 'win32'
        ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
            .flatMap((root) =>
              root && isAbsolute(root)
                ? [join(root, 'Microsoft Office', 'root', 'Office16', 'OUTLOOK.EXE')]
                : [],
            )
            .concat(join(home, 'AppData', 'Local', 'Microsoft', 'WindowsApps', 'olk.exe'))
        : [];
  return (await Promise.all(paths.map((path) => regular(path)))).some(Boolean);
}

async function inspect(bridge: Bridge, health: Health): Promise<Result> {
  try {
    const state = await health(bridge);
    if (state.connected && !state.paired) return { whatsapp: 'unverified' };
    if (state.connected) {
      for (const name of ['whatsapp.db', 'messages.db']) {
        if (!(await regular(join(bridge.directory, 'store', name), true)))
          return { whatsapp: 'unverified' };
      }
    }
    // Return readiness only. The QR code, store and any identity are out of scope here.
    return {
      whatsapp: state.connected ? 'connected' : state.paired ? 'paired' : 'unpaired',
      bridge,
    };
  } catch (e) {
    return {
      whatsapp:
        e instanceof Error && 'code' in e && e.code === 'ECONNREFUSED' ? 'offline' : 'unverified',
    };
  }
}

export async function detectSetup(options: Options, health: Health = bridgeStatus) {
  const { home, managedDirectory, saved, running, outlookFile } = options;
  if (options.outlookOnly) {
    const readiness: Readiness = {
      whatsapp: 'checking',
      build: false,
      managed: false,
      outlook: (await regular(outlookFile, true))
        ? 'saved'
        : (await outlookInstalled(home))
          ? 'installed'
          : 'missing',
    };
    return { readiness, bridge: undefined };
  }
  const paths = [
    ...new Set([
      ...bridgeFolders(home),
      ...saved.filter((p) => p !== managedDirectory).slice(0, 8),
    ]),
  ];
  const [available, managed, build, stored, installed] = await Promise.all([
    Promise.all(paths.map(candidate)),
    candidate(managedDirectory),
    buildToolsPresent(),
    regular(outlookFile, true),
    outlookInstalled(home),
  ]);
  const matching = paths.filter((_, i) => available[i]);
  let result: Result;
  if (running) result = await inspect(running, health);
  else if (matching.length + (managed ? 1 : 0) > 1) result = { whatsapp: 'ambiguous' };
  else if (managed) result = { whatsapp: 'managed' };
  else if (matching[0]) result = await inspect({ directory: matching[0], port: 8080 }, health);
  else result = { whatsapp: 'missing' };
  const readiness: Readiness = {
    whatsapp: result.whatsapp,
    managed,
    build,
    outlook: stored ? 'saved' : installed ? 'installed' : 'missing',
  };
  return { readiness, bridge: result.bridge };
}
