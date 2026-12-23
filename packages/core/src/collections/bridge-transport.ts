import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { createConnection, type Socket } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { CollectionError } from './model.js';
import type { Bridge } from './sources.js';

export const bridgeBinary =
  process.platform === 'win32' ? 'whatsapp-bridge.exe' : 'whatsapp-bridge';
const loopback = '127.0.0.1';
const responseLimit = 16 * 1024;
const run = promisify(execFile);
const commandOptions = {
  timeout: 4500,
  maxBuffer: 512 * 1024,
  windowsHide: true,
  env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' },
};

export class BridgeVerificationError extends CollectionError {
  constructor() {
    super(
      'Cannot verify the WhatsApp bridge. Run whatsapp-bridge from the selected folder and retry.',
    );
  }
}

interface Pair {
  server: number;
  client: number;
}

function only<T>(matches: T[]) {
  if (matches.length !== 1 || matches[0] === undefined) throw new BridgeVerificationError();
  return matches[0];
}

// lsof emits NUL-delimited fields, with a newline after each process or file record.
// Select the accepted socket, never the listener or the reverse (client) descriptor.
export function macOwner(data: string, { server, client }: Pair) {
  const target = `n${loopback}:${server}->${loopback}:${client}`;
  let pid = 0;
  const matches: number[] = [];
  for (const record of data.split('\0\n')) {
    const fields = record.split('\0');
    if (record.startsWith('p')) pid = Number(fields[0]?.slice(1));
    if (record.startsWith('f') && fields.includes(target)) matches.push(pid);
  }
  if (!matches.length) return undefined;
  const owner = only(matches);
  if (!Number.isSafeInteger(owner) || owner < 1) throw new BridgeVerificationError();
  return owner;
}

export function macImage(data: string) {
  const records = data.split('\0\n').map((record) => record.split('\0'));
  const cwd = only(records.filter((fields) => fields[0] === 'fcwd'));
  // The first text mapping is the main executable. Never accept a library mapped later.
  const image = records.find((fields) => fields[0] === 'ftxt');
  if (!image) throw new BridgeVerificationError();
  const field = (fields: string[], key: string) =>
    only(fields.filter((value) => value.startsWith(key))).slice(1);
  return {
    cwd: field(cwd, 'n'),
    path: field(image, 'n'),
    inode: field(image, 'i'),
    device: field(image, 'D'),
  };
}

export async function verifyMac(pair: Pair, path: string, directory: string, pid?: number) {
  const owner = async () => {
    const { stdout } = await run(
      '/usr/sbin/lsof',
      ['-anP', `-iTCP:${pair.server}`, '-sTCP:ESTABLISHED', '-F0pfn'],
      commandOptions,
    );
    return macOwner(stdout, pair);
  };
  let actual = await owner();
  // The kernel can finish the handshake just before the bridge calls accept().
  if (!actual) {
    await delay(100);
    actual = await owner();
  }
  if (!actual || (pid !== undefined && actual !== pid)) return false;
  const { stdout } = await run(
    '/usr/sbin/lsof',
    ['-anP', '-p', String(actual), '-d', 'cwd,txt', '-F0fnDi'],
    commandOptions,
  );
  const image = macImage(stdout);
  const info = await stat(path, { bigint: true });
  return (
    image.cwd === directory &&
    image.path === path &&
    BigInt(image.inode) === info.ino &&
    BigInt(image.device) === info.dev &&
    (await owner()) === actual
  );
}

export function linuxInode(data: string, { server, client }: Pair) {
  const address = (port: number) => `0100007F:${port.toString(16).padStart(4, '0').toUpperCase()}`;
  const matches = data
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(
      (fields) =>
        fields[1] === address(server) && fields[2] === address(client) && fields[3] === '01',
    );
  const inode = only(matches)[9];
  if (!inode || !/^[1-9]\d*$/.test(inode)) throw new BridgeVerificationError();
  return inode;
}

async function verifyLinux(pair: Pair, path: string, directory: string, pid?: number) {
  const owner = async () => linuxInode(await readFile('/proc/net/tcp', 'utf8'), pair);
  const inode = await owner();
  const pids = pid === undefined ? await readdir('/proc') : [String(pid)];
  const link = (file: string) => readlink(file).catch(() => undefined);
  for (const id of pids) {
    if (!/^[1-9]\d*$/.test(id)) continue;
    const proc = `/proc/${id}`;
    if ((await link(`${proc}/exe`)) !== path || (await link(`${proc}/cwd`)) !== directory) continue;
    for (const fd of await readdir(`${proc}/fd`)) {
      if ((await link(`${proc}/fd/${fd}`)) === `socket:[${inode}]`)
        return (await owner()) === inode;
    }
  }
  return false;
}

async function verifyWindows({ server, client }: Pair, path: string, pid?: number) {
  const root = process.env.SystemRoot;
  if (!root || !/^[a-z]:\\Windows$/i.test(root)) return false;
  const system = join(root, 'System32');
  const shell = join(system, 'WindowsPowerShell', 'v1.0');
  // Only numeric kernel ports enter the script. Never interpolate paths, tokens or user input.
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    function Get-BridgePeer {
      $peers = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ${server} -RemoteAddress 127.0.0.1 -RemotePort ${client} -State Established)
      if ($peers.Count -ne 1) { exit 1 }
      $peers[0].OwningProcess
    }
    $owner = Get-BridgePeer
    $process = Get-Process -Id $owner
    $path = $process.Path
    if ($process.HasExited -or $owner -ne (Get-BridgePeer)) { exit 1 }
    @{pid=$owner;path=$path} | ConvertTo-Json -Compress
  `;
  const { stdout } = await run(
    join(shell, 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    {
      ...commandOptions,
      cwd: system,
      env: { SystemRoot: root, windir: root, PATH: system, PSModulePath: join(shell, 'Modules') },
    },
  );
  const owner = z
    .object({ pid: z.number().int().positive(), path: z.string() })
    .parse(JSON.parse(stdout));
  return (
    (pid === undefined || pid === owner.pid) && owner.path.toLowerCase() === path.toLowerCase()
  );
}

async function verifyPeer(bridge: Bridge, pair: Pair) {
  if (
    !isAbsolute(bridge.directory) ||
    bridge.directory.startsWith('\\') ||
    bridge.directory.startsWith('//')
  )
    return false;
  const folder = await lstat(bridge.directory);
  if (!folder.isDirectory()) return false;
  const directory = await realpath(bridge.directory);
  const path = join(directory, bridgeBinary);
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1) return false;
  if (
    process.platform !== 'win32' &&
    [folder, info].some((file) => file.uid !== process.getuid?.() || (file.mode & 0o022) !== 0)
  )
    return false;
  switch (process.platform) {
    case 'darwin':
      return verifyMac(pair, path, directory, bridge.pid);
    case 'linux':
      return verifyLinux(pair, path, directory, bridge.pid);
    case 'win32':
      return verifyWindows(pair, path, bridge.pid);
    default:
      return false;
  }
}

type Action =
  'status' | 'reconnect' | { recipient: string; message: string; beforeSend: () => Promise<void> };

function exchange(socket: Socket, port: number, action: Action, token: string) {
  const body =
    typeof action === 'object'
      ? JSON.stringify({ recipient: action.recipient, message: action.message })
      : undefined;
  return new Promise<unknown>((resolve, reject) => {
    // A supplied createConnection with no Agent uses this socket exclusively. No pool,
    // retry, redirect, proxy or second TCP handshake may ever inherit the authorization.
    const req = request({
      host: loopback,
      port,
      createConnection: () => socket,
      path: body
        ? '/api/send'
        : action === 'reconnect'
          ? '/api/connection/reconnect'
          : '/api/connection',
      method: action === 'status' ? 'GET' : 'POST',
      maxHeaderSize: responseLimit,
      headers: { Connection: 'close' },
    });
    const fail = () => {
      req.destroy();
      reject(new CollectionError('Check the bridge folder and restart the WhatsApp bridge.'));
    };
    req.once('error', fail);
    req.once('upgrade', fail);
    req.once('socket', (bound) => {
      if (bound !== socket || socket.destroyed) return fail();
      req.setHeader('Authorization', `Bearer ${token}`);
      if (body) {
        req.setHeader('Content-Type', 'application/json');
        req.setHeader('Content-Length', Buffer.byteLength(body));
      }
      req.end(body);
    });
    req.once('response', (response) => {
      response.once('error', fail);
      if (response.statusCode !== 200) return fail();
      const chunks: Buffer[] = [];
      let length = 0;
      response.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > responseLimit) return fail();
        chunks.push(chunk);
      });
      response.once('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          fail();
        }
      });
    });
  });
}

// Internal seam for synthetic, ephemeral-port peers. The public bridgeStatus restricts ports.
export async function bridgeRequest(
  bridge: Bridge,
  action: Action,
  credential: () => Promise<string>,
  verify = verifyPeer,
) {
  const socket = createConnection({ host: loopback, port: bridge.port, family: 4 });
  const unavailable = () =>
    new CollectionError('No supported bridge responded. Start the WhatsApp MCP bridge first.');
  const timeout = setTimeout(() => socket.destroy(), 8000);
  // Keep an error handler installed while native metadata is being inspected.
  socket.on('error', () => socket.destroy());
  try {
    const connect = once(socket, 'connect');
    const closed = once(socket, 'close').then(() => {
      throw unavailable();
    });
    const authenticate = async () => {
      await connect;
      const pair = { server: socket.remotePort, client: socket.localPort };
      if (
        socket.localAddress !== loopback ||
        socket.remoteAddress !== loopback ||
        pair.server !== bridge.port ||
        pair.client === undefined ||
        !(await verify(bridge, { server: pair.server, client: pair.client }).catch(() => false))
      )
        throw new BridgeVerificationError();
      if (socket.destroyed) throw unavailable();
      return { token: await credential(), pair: { server: pair.server, client: pair.client } };
    };
    const { token, pair } = await Promise.race([authenticate(), closed]);
    if (socket.destroyed) throw unavailable();
    // Never return while a guard is durably recording an intent, even if the peer
    // disconnects. If it did, the post-guard check stops the HTTP write.
    if (typeof action === 'object') await action.beforeSend();
    if (
      socket.readyState !== 'open' ||
      socket.localPort !== pair.client ||
      socket.remotePort !== pair.server
    )
      throw unavailable();
    return await Promise.race([exchange(socket, pair.server, action, token), closed]);
  } catch (err) {
    if (err instanceof CollectionError) throw err;
    const failure = unavailable();
    if (err instanceof Error && 'code' in err && err.code === 'ECONNREFUSED')
      throw Object.assign(failure, { code: 'ECONNREFUSED' });
    throw failure;
  } finally {
    clearTimeout(timeout);
    socket.destroy();
  }
}
