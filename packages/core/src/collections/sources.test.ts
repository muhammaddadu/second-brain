import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as transport from './bridge-transport.js';
import { collectionSpec, digest } from './model.js';
import {
  type Bridge,
  bridgeAccount,
  bridgeContacts,
  bridgeRows,
  bridgeStatus,
  feedContacts,
  microsoftAccount,
  microsoftToken,
  outlookContacts,
  readOutlook,
  replyWindow,
  sendDirectReply,
  startOutlook,
} from './sources.js';

const since = Date.parse('2026-02-02T00:00:00Z');
const date = (seconds: number) => new Date(since + seconds * 1000).toISOString();
const fetchMock = vi.fn<typeof fetch>();
let bridge: Bridge;
const store = (file: string) => join(bridge.directory, 'store', file);
beforeEach(async () => {
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(Date, 'now').mockReturnValue(since + 3600000);
  bridge = { directory: await mkdtemp(join(tmpdir(), 'collections sources ')), port: 8080 };
  await mkdir(store(''));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
  await rm(bridge.directory, { recursive: true, force: true });
});

it('routes status and reconnect through verified sockets with the selected token and a bounded public result', async () => {
  const request = vi
    .spyOn(transport, 'bridgeRequest')
    .mockImplementation(async (_bridge, _action, credential) => {
      expect(await credential()).toBe('a'.repeat(64));
      return {
        connected: false,
        paired: false,
        qrCode: 'sample',
        state: 'pairing',
        extra: 'discard',
      };
    });
  await expect(bridgeStatus({ ...bridge, port: 8181 })).rejects.toThrow(/port/);
  expect(request).not.toHaveBeenCalled();
  await writeFile(store('.bridge-token'), 'invalid');
  await expect(bridgeStatus(bridge)).rejects.toThrow(/token/);
  await writeFile(store('.bridge-token'), 'a'.repeat(64));
  for (const reconnect of [false, true]) {
    await expect(bridgeStatus(bridge, reconnect)).resolves.toEqual({
      connected: false,
      paired: false,
      qrCode: 'sample',
      state: 'pairing',
    });
    expect(request).toHaveBeenLastCalledWith(
      bridge,
      reconnect ? 'reconnect' : 'status',
      expect.any(Function),
    );
  }
  request.mockResolvedValueOnce({ state: 'private' });
  await expect(bridgeStatus(bridge)).rejects.toThrow(/^Unexpected WhatsApp bridge status/);
  expect(fetchMock).not.toHaveBeenCalled();
});

const scope = '101@s.whatsapp.net';
it('allows a direct text reply only after an exact bridge confirmation', async () => {
  const request = vi
    .spyOn(transport, 'bridgeRequest')
    .mockRejectedValue(new Error('unexpected send'));
  const guard = vi.fn(async () => {});
  for (const target of [
    '101@lid',
    '101@g.us',
    '+101@s.whatsapp.net',
    '101:1@s.whatsapp.net',
    '101@s.whatsapp.net\n',
    '0@s.whatsapp.net',
  ]) {
    await expect(sendDirectReply(bridge, target, 'test', guard)).rejects.toThrow(/direct/);
    expect(await replyWindow(bridge, target)).toMatchObject({ blocked: true, reason: 'scope' });
  }
  await expect(sendDirectReply(bridge, scope, ' ', guard)).rejects.toThrow(/text/);
  expect(request).not.toHaveBeenCalled();
  for (const response of [
    { success: true },
    { success: true, message: 'Message sent to other' },
    { success: false, message: 'sensitive' },
  ]) {
    request.mockResolvedValueOnce(response);
    await expect(sendDirectReply(bridge, scope, 'test', guard)).rejects.toThrow(
      /^Reply delivery uncertain/,
    );
  }
  request.mockResolvedValueOnce({ success: true, message: `Message sent to ${scope}` });
  await sendDirectReply(bridge, scope, 'test', guard);
  expect(request).toHaveBeenLastCalledWith(
    bridge,
    { recipient: scope, message: 'test', beforeSend: guard },
    expect.any(Function),
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it('selects a single unambiguous direct inbound and refuses later outgoing, retracted, unsupported or mixed rows', async () => {
  const db = new DatabaseSync(store('messages.db'));
  try {
    db.exec(`CREATE TABLE messages (
      id TEXT, chat_jid TEXT, sender TEXT, content TEXT, timestamp TIMESTAMP,
      is_from_me BOOLEAN, media_type TEXT, filename TEXT, url TEXT, media_key BLOB,
      file_sha256 BLOB, file_enc_sha256 BLOB, file_length INTEGER, deleted_at TIMESTAMP,
      quoted_message_id TEXT, PRIMARY KEY(id,chat_jid)
    )`);
    const add = db.prepare(
      'INSERT INTO messages(id,chat_jid,sender,content,timestamp,is_from_me,media_type,deleted_at) VALUES(?,?,?,?,?,?,?,?)',
    );
    const read = (start = since) => replyWindow(bridge, scope, start);
    expect(await read()).toEqual({ incoming: null, blocked: false, lastOwn: 0 });
    add.run('me', scope, '900', 'own', date(1), 1, '', null);
    add.run('a', scope, '101', 'inbound', date(2.123), 0, '', null);
    add.run('b', '101@lid', '101', 'other', date(4), 1, '', null);
    const ok = {
      incoming: { id: 'a', text: 'inbound', at: since + 2123 },
      blocked: false,
      lastOwn: since + 1000,
    };
    expect(await read()).toEqual(ok);
    db.exec("UPDATE messages SET quoted_message_id='previous' WHERE id='a'");
    expect(await read()).toMatchObject({ blocked: true, reason: 'unsupported' });
    db.exec("UPDATE messages SET quoted_message_id=NULL WHERE id='a'");
    for (const [at, own, sender, media, deleted, text, reason] of [
      [3, 1, '900', '', null, 'reply', 'outgoing'],
      [2.123, 1, '900', '', null, 'reply', 'ambiguous'],
      [2.123, 0, '101', '', null, 'tie', 'ambiguous'],
      [3, 0, '101', '', date(5), 'retracted', 'deleted'],
      [3, 0, '102', '', null, 'wrong sender', 'sender'],
      [3, 0, '101', 'reaction', null, 'ok', 'unsupported'],
      [3, 0, '101', 'audio', null, '[transcript]', 'unsupported'],
      [3, 0, '101', '', null, '📇 shared contact', 'unsupported'],
      [3, 0, '101', '', null, 'next', 'ambiguous'],
      [1.5, 0, '101', 'image', null, 'earlier caption', 'unsupported'],
    ] as const) {
      add.run('latest', scope, sender, text, date(at), own, media, deleted);
      expect(await read()).toMatchObject({
        incoming: null,
        blocked: true,
        reason,
        lastOwn: own ? since + at * 1000 : since + 1000,
      });
      db.exec("DELETE FROM messages WHERE id='latest'");
    }
    add.run('old', scope, '101', 'previous', date(1.5), 0, '', null);
    expect(await read(since + 1500)).toEqual(ok);
    expect(await read(since + 2123)).toEqual({
      incoming: null,
      blocked: false,
      lastOwn: since + 1000,
    });
    add.run('bad', scope, '101', 'test', 'invalid time', 0, '', null);
    expect(await read()).toMatchObject({ incoming: null, blocked: true, reason: 'ambiguous' });
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

it('requires exactly one linked device and returns an opaque account key', async () => {
  const db = new DatabaseSync(store('whatsapp.db'));
  try {
    db.exec('CREATE TABLE whatsmeow_device (jid TEXT PRIMARY KEY)');
    await expect(bridgeAccount(bridge)).rejects.toThrow(/exactly one/);
    db.exec("INSERT INTO whatsmeow_device VALUES ('101:3@s.whatsapp.net')");
    expect(await bridgeAccount(bridge)).toEqual(digest('101'));
    db.exec("UPDATE whatsmeow_device SET jid='101@s.whatsapp.net'");
    expect(await bridgeAccount(bridge)).toEqual(digest('101'));
    db.exec("UPDATE whatsmeow_device SET jid='101@lid'");
    await expect(bridgeAccount(bridge)).rejects.toThrow(/exactly one/);
    db.exec("UPDATE whatsmeow_device SET jid='101@s.whatsapp.net'");
    db.exec("INSERT INTO whatsmeow_device VALUES ('102:4@s.whatsapp.net')");
    await expect(bridgeAccount(bridge)).rejects.toThrow(/exactly one/);
  } finally {
    db.close();
  }
});

it('discovers direct WhatsApp headers and loads only the chosen inbound text', async () => {
  const db = new DatabaseSync(store('messages.db'));
  try {
    db.exec(`CREATE TABLE messages (id TEXT, chat_jid TEXT, content TEXT, timestamp TIMESTAMP, is_from_me BOOLEAN, deleted_at TIMESTAMP);
   CREATE TABLE chats (jid TEXT PRIMARY KEY, name TEXT);
   INSERT INTO chats VALUES ('101@s.whatsapp.net','Sam'),('102@lid','Sam'),('103@lid','+00 000 0000')`);
    const add = db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)');
    const jid = '101@s.whatsapp.net';
    add.run('a', jid, 'text', date(1), 0, null);
    add.run('b', '102@lid', 'other', date(2), 0, null);
    add.run('c', '103@lid', 'other', date(3), 0, null);
    add.run('d', jid, 'reply', date(4), 1, null);
    add.run('e', jid, 'deleted', date(5), 0, date(6));
    add.run('f', jid, 'stale', date(-1), 0, null);
    add.run('g', '101@g.us', 'group', date(7), 0, null);
    add.run('h', 'bad@lid', 'invalid', date(8), 0, null);
    add.run('i', jid, ' ', date(0), 0, null);
    expect(await bridgeContacts(bridge, since)).toEqual([
      { scope: '103@lid', person: 'Contact' },
      { scope: '102@lid', person: 'Sam' },
      { scope: jid, person: 'Sam' },
    ]);
    expect(await bridgeRows(bridge, jid, since)).toEqual([
      { id: 'a', sender: jid, at: date(1), text: 'text' },
    ]);
    await expect(bridgeRows(bridge, '101@g.us', since)).rejects.toThrow(/direct/);
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

it('limits discovery to 30 exact senders from the last 100 local entries', () => {
  const row = (sender: string, seconds: number) => ({
    id: String(seconds),
    sender,
    at: date(seconds),
    text: 'private text',
  });
  expect(
    feedContacts(
      [row('Alpha', 3), row('alpha', 5), row('Alpha', 7), row('stale', -1), row('future', 3601)],
      since,
    ),
  ).toEqual([
    { scope: 'Alpha', person: 'Alpha' },
    { scope: 'alpha', person: 'alpha' },
  ]);
  expect(
    feedContacts(
      [row('unexpected', 0), ...Array.from({ length: 100 }, (_, i) => row('recent', i + 1))],
      since,
    ),
  ).toHaveLength(1);
  const found = feedContacts(
    Array.from({ length: 50 }, (_, i) => row(`sender${i}`, i)),
    since,
  );
  expect(found).toHaveLength(30);
  const ambiguous = feedContacts(
    ['NUL', '[Sam] / Team', 'mail@example.test', '..', 'J'.repeat(78)].map(row),
    since,
  );
  for (const contact of ambiguous)
    expect(collectionSpec.shape.person.safeParse(contact.person).success).toBe(true);
  expect(ambiguous.find((c) => c.scope === 'NUL')?.person).toBe('Contact');
  expect(fetchMock).not.toHaveBeenCalled();
});

const client = '00000000-0000-4000-8000-000000000001';
it('requests delegated read access and handles waiting, denial, expiry and refresh', async () => {
  await expect(startOutlook('not an ID')).rejects.toThrow(/application/);
  expect(fetchMock).not.toHaveBeenCalled();
  const consent = {
    device_code: 'test-device',
    user_code: 'test-user',
    expires_in: 60,
    interval: 5,
  };
  fetchMock.mockResolvedValueOnce(Response.json(consent));
  expect(await startOutlook(client)).toEqual(consent);
  const params = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));
  expect(params.get('scope')?.split(' ')).toEqual([
    'offline_access',
    'https://graph.microsoft.com/Mail.Read',
    'https://graph.microsoft.com/User.Read',
  ]);
  for (const error of [
    'authorization_pending',
    'slow_down',
    'authorization_declined',
    'expired_token',
  ]) {
    fetchMock.mockResolvedValueOnce(Response.json({ error }, { status: 400 }));
    const result = microsoftToken(client, consent.device_code);
    if (error === 'authorization_pending' || error === 'slow_down')
      await expect(result).resolves.toBeNull();
    else await expect(result).rejects.toThrow(/expired or was denied/);
  }
  fetchMock.mockResolvedValueOnce(
    Response.json({ access_token: 'synthetic-access', refresh_token: 'rotated' }),
  );
  expect(await microsoftToken(client, 'synthetic-refresh', true)).toMatchObject({
    refresh_token: 'rotated',
  });
  expect(String(fetchMock.mock.calls.at(-1)?.[1]?.body)).toContain('grant_type=refresh_token');
  fetchMock.mockResolvedValueOnce(
    Response.json({ id: 'example', userPrincipalName: 'example@example.test' }),
  );
  expect(await microsoftAccount('synthetic-access')).toEqual({
    account: digest('example'),
    name: 'example@example.test',
  });
});

const inbox = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages';
const header = (address: string, name: string, seconds: number) => ({
  receivedDateTime: date(seconds),
  from: { emailAddress: { address, name } },
});
it('requests only recent Outlook headers and preserves same-name identities across pages', async () => {
  const next = `${inbox}?$select=receivedDateTime,from&$skip=2`;
  fetchMock.mockResolvedValueOnce(
    Response.json({
      value: [header('sam@example.test', 'Sam', 10), header('SAM@example.test', 'Earlier name', 9)],
      '@odata.nextLink': next,
    }),
  );
  fetchMock.mockResolvedValueOnce(
    Response.json({
      value: [
        header('other@example.test', 'Sam', 8),
        header('third@example.test', '[[Eve]]', 7),
        header('stale@example.test', 'Old', -1),
      ],
    }),
  );
  expect(await outlookContacts('fixture', since)).toEqual([
    { scope: 'sam@example.test', person: 'Sam' },
    { scope: 'other@example.test', person: 'Sam' },
    { scope: 'third@example.test', person: 'Eve' },
  ]);
  const params = new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams;
  expect(params.get('$top')).toBe('100');
  expect(params.get('$orderby')).toBe('receivedDateTime desc');
  expect(params.get('$filter')).toContain(date(0));
  for (const [request] of fetchMock.mock.calls)
    expect(new URL(String(request)).searchParams.get('$select')).toBe('receivedDateTime,from');
});

it('refuses discovery paging that would fetch message bodies', async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ value: [], '@odata.nextLink': `${inbox}?$select=body` }),
  );
  await expect(outlookContacts('fixture', since)).rejects.toThrow(/discovery fields/);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('filters the inbox by sender, follows paging and refuses redirects to another account', async () => {
  const msg = {
    ...header("sam.o'neil@example.test", 'Sam', 7),
    id: 'fixture-1',
    subject: 'Walk',
    bodyPreview: 'Confirmed.',
  };
  const sender = msg.from.emailAddress.address;
  const next = `${inbox}?$skip=1`;
  fetchMock.mockResolvedValueOnce(Response.json({ value: [msg], '@odata.nextLink': next }));
  fetchMock.mockResolvedValueOnce(
    Response.json({
      value: [
        { ...msg, id: 'fixture-2' },
        { ...msg, ...header('other@example.test', 'Other', 8) },
      ],
    }),
  );
  const rows = await readOutlook('fixture', sender, since);
  expect(rows.map((r) => r.id)).toEqual(['fixture-1', 'fixture-2']);
  const params = new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams;
  expect(params.get('$filter')).toBe(
    `receivedDateTime ge ${date(0)} and from/emailAddress/address eq 'sam.o''neil@example.test'`,
  );
  expect(fetchMock.mock.calls[1]?.[0]).toBe(next);
  for (const url of [
    'https://example.test/other',
    'https://graph.microsoft.com/v1.0/me/../users/other/messages',
  ]) {
    fetchMock.mockResolvedValueOnce(Response.json({ value: [], '@odata.nextLink': url }));
    await expect(readOutlook('fixture', sender, since)).rejects.toThrow(/paging/);
  }
  expect(fetchMock).toHaveBeenCalledTimes(4);
});
