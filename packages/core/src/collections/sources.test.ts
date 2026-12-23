import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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

it('probes the loopback challenge before ever attaching bridge credentials', async () => {
  await expect(bridgeStatus({ ...bridge, port: 8181 })).rejects.toThrow(/port/);
  expect(fetchMock).not.toHaveBeenCalled();
  const challenge = (realm: string) =>
    new Response('Unauthorized\n', {
      status: 401,
      headers: { 'WWW-Authenticate': `Bearer realm="${realm}"` },
    });
  fetchMock.mockResolvedValueOnce(challenge('unrelated'));
  await expect(bridgeStatus(bridge)).rejects.toThrow(/supported bridge/);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0]?.[1]?.headers).toBeUndefined();
  const credential = 'a'.repeat(64);
  await writeFile(store('.bridge-token'), credential);
  fetchMock.mockResolvedValueOnce(challenge('whatsapp-bridge')).mockResolvedValueOnce(
    Response.json({
      connected: false,
      paired: false,
      qrCode: 'sample',
      state: 'pairing',
      extra: 'discard',
    }),
  );
  await expect(bridgeStatus(bridge, true)).resolves.toEqual({
    connected: false,
    paired: false,
    qrCode: 'sample',
    state: 'pairing',
  });
  expect(fetchMock).toHaveBeenLastCalledWith(
    'http://127.0.0.1:8080/api/connection/reconnect',
    expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${credential}` },
    }),
  );
});

it('requires exactly one linked device and returns an opaque account key', async () => {
  const db = new DatabaseSync(store('whatsapp.db'));
  try {
    db.exec('CREATE TABLE whatsmeow_device (jid TEXT PRIMARY KEY)');
    await expect(bridgeAccount(bridge)).rejects.toThrow(/exactly one/);
    db.exec("INSERT INTO whatsmeow_device VALUES ('101:3@s.whatsapp.net')");
    expect(await bridgeAccount(bridge)).toEqual(digest('101'));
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
