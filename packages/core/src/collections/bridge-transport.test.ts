import { once } from 'node:events';
import { realpath } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import {
  BridgeVerificationError,
  bridgeRequest,
  linuxInode,
  macImage,
  macOwner,
  verifyMac,
} from './bridge-transport.js';
import { CollectionError } from './model.js';

const pair = { server: 8080, client: 52701 };
const credential = vi.fn(async () => 'a'.repeat(64));
const approve = async () => true;
const servers = new Set<ReturnType<typeof createServer>>();
afterEach(async () => {
  credential.mockClear();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  servers.clear();
});

async function syntheticPeer(handler: RequestListener) {
  const server = createServer(handler);
  servers.add(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected ephemeral IPv4 socket');
  const connections = vi.fn();
  server.on('connection', connections);
  return { bridge: { port: address.port, directory: 'synthetic' }, connections, server };
}

it('requires the exact established server-side pair and one owner', () => {
  const rows = [
    'p11',
    'f12\0n127.0.0.1:52701->127.0.0.1:8080',
    'p12',
    'f17\0n127.0.0.1:8080->127.0.0.1:52702',
    'p13',
    'f11\0n127.0.0.1:8080->127.0.0.1:52701',
  ];
  const records = rows.join('\0\n');
  expect(macOwner(records, pair)).toBe(13);
  expect(macOwner(records, { ...pair, client: 52703 })).toBeUndefined();
  expect(() => macOwner(`${records}\0\n${records}`, pair)).toThrow(BridgeVerificationError);
  expect(
    macImage(
      'p13\0\nfcwd\0n/test\0\nftxt\0D0x12\0i123\0n/test/other\0\nftxt\0D0x12\0i124\0n/test/whatsapp-bridge\0\n',
    ),
  ).toMatchObject({ path: '/test/other', cwd: '/test' });
  const linux = `
    0: 0100007F:1F90 0100007F:CDDD 0A 0 0 0 0 0 111
    1: 0100007F:CDDD 0100007F:1F90 01 0 0 0 0 0 222
    2: 0100007F:1F90 0100007F:CDDD 01 0 0 0 0 0 333`;
  expect(linuxInode(linux, pair)).toBe('333');
  expect(() => linuxInode(linux, { ...pair, client: 52702 })).toThrow(BridgeVerificationError);
});

it.runIf(process.platform === 'darwin')(
  'checks real macOS PID, program and working directory on an isolated ephemeral socket',
  async () => {
    const { bridge } = await syntheticPeer((_req, res) => res.end('{}'));
    const binary = await realpath(process.execPath);
    const directory = await realpath(process.cwd());
    await expect(
      bridgeRequest(bridge, 'status', credential, (_, pair) =>
        verifyMac(pair, binary, directory, process.pid),
      ),
    ).resolves.toEqual({});
    credential.mockClear();
    for (const [file, cwd, pid] of [
      [binary, directory, process.pid + 1],
      [binary, `${directory}/other`, process.pid],
      [`${directory}/whatsapp-bridge`, directory, process.pid],
    ] as const) {
      await expect(
        bridgeRequest(bridge, 'status', credential, (_, pair) => verifyMac(pair, file, cwd, pid)),
      ).rejects.toThrow(BridgeVerificationError);
    }
    expect(credential).not.toHaveBeenCalled();
  },
);

it('never reads credentials or writes an HTTP request to a challenge impersonator', async () => {
  const peer = vi.fn<RequestListener>((_, res) => {
    res.writeHead(401, { 'WWW-Authenticate': 'Bearer realm="whatsapp-bridge"' });
    res.end('Unauthorized');
  });
  const { bridge, connections, server } = await syntheticPeer(peer);
  const guard = vi.fn(async () => {});
  for (const action of [
    'status',
    'reconnect',
    { recipient: '101@s.whatsapp.net', message: 'test', beforeSend: guard },
  ] as const) {
    const accepted = once(server, 'connection');
    await expect(bridgeRequest(bridge, action, credential)).rejects.toThrow(
      BridgeVerificationError,
    );
    await accepted;
  }
  expect(connections).toHaveBeenCalledTimes(3);
  expect(peer).not.toHaveBeenCalled();
  expect(credential).not.toHaveBeenCalled();
  expect(guard).not.toHaveBeenCalled();
});

it('uses each pinned socket once for status, reconnect or a guarded text reply', async () => {
  const received: unknown[] = [];
  const ports: number[] = [];
  const { bridge, connections } = await syntheticPeer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      received.push([req.socket.remotePort, req.method, req.url, req.headers.authorization, body]);
      res.end('{}');
    });
  });
  const beforeSend = vi.fn(async () => {});
  const recipient = '101@s.whatsapp.net';
  const message = '☀️';
  for (const action of ['status', 'reconnect', { recipient, message, beforeSend }] as const) {
    await expect(
      bridgeRequest(bridge, action, credential, async (_, pair) => {
        ports.push(pair.client);
        return true;
      }),
    ).resolves.toEqual({});
  }
  const auth = `Bearer ${'a'.repeat(64)}`;
  expect(received).toEqual([
    [ports[0], 'GET', '/api/connection', auth, ''],
    [ports[1], 'POST', '/api/connection/reconnect', auth, ''],
    [ports[2], 'POST', '/api/send', auth, JSON.stringify({ recipient, message })],
  ]);
  expect(connections).toHaveBeenCalledTimes(3);
  expect(beforeSend).toHaveBeenCalledOnce();
});

it('fails closed when the final reply guard blocks, including after a socket loss', async () => {
  const peer = vi.fn<RequestListener>();
  const { bridge, connections, server } = await syntheticPeer(peer);
  const beforeSend = async () => {
    throw new CollectionError('Paused');
  };
  const action = { recipient: '101@s.whatsapp.net', message: 'test', beforeSend };
  const accepted = once(server, 'connection');
  await expect(bridgeRequest(bridge, action, credential, approve)).rejects.toThrow('Paused');
  await accepted;
  server.once('connection', (socket) => socket.destroy());
  await expect(
    bridgeRequest(bridge, { ...action, beforeSend: async () => {} }, credential, async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return true;
    }),
  ).rejects.toThrow(CollectionError);
  expect(peer).not.toHaveBeenCalled();
  expect(connections).toHaveBeenCalledTimes(2);
});

it.each([302, 401, 200])(
  'rejects redirects, auth errors and oversize responses without leaking details (%s)',
  async (status) => {
    const { bridge, connections } = await syntheticPeer((_, res) => {
      res.writeHead(status, { Location: '/again' });
      res.end(JSON.stringify({ secret: 'private'.repeat(3000) }));
    });
    await expect(bridgeRequest(bridge, 'status', credential, approve)).rejects.toThrow(
      /^Check the bridge folder/,
    );
    expect(connections).toHaveBeenCalledOnce();
  },
);

it('does not return before a running durable guard settles after a disconnect', async () => {
  const peer = vi.fn<RequestListener>();
  const { bridge, server } = await syntheticPeer(peer);
  const accepted = once(server, 'connection');
  let recorded = false;
  const beforeSend = async () => {
    await accepted;
    server.closeAllConnections();
    await new Promise((resolve) => setTimeout(resolve, 25));
    recorded = true;
  };
  await expect(
    bridgeRequest(
      bridge,
      { recipient: '101@s.whatsapp.net', message: 'test', beforeSend },
      credential,
      approve,
    ),
  ).rejects.toThrow(CollectionError);
  expect(recorded).toBe(true);
  expect(peer).not.toHaveBeenCalled();
});

it('bounds the wait for a silent peer and never follows with a second request', async () => {
  const { server, bridge, connections } = await syntheticPeer(() => {});
  const accepted = once(server, 'request');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = expect(bridgeRequest(bridge, 'status', credential, approve)).rejects.toThrow(
      CollectionError,
    );
    await accepted;
    vi.advanceTimersByTime(8100);
    await result;
    expect(connections).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
