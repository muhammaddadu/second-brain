import { lstat, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { z } from 'zod';
import { bridgeRequest } from './bridge-transport.js';

export { BridgeVerificationError } from './bridge-transport.js';

import { CollectionError, collectionSpec, digest, type Entry, feed } from './model.js';

export async function readFeed(file: string): Promise<Entry[]> {
  const info = await lstat(file);
  if (!info.isFile() || info.size > 2_000_000 || !file.endsWith('.json'))
    throw new CollectionError('Choose a regular JSON feed below 2 MB.');
  const result = feed.safeParse(JSON.parse(await readFile(file, 'utf8')));
  if (!result.success)
    throw new CollectionError('Expected an array of id, at (ISO date), sender and text strings.');
  return result.data;
}

export interface Contact {
  scope: string;
  person: string;
}
const CONTACT_LIMIT = 30;
const DISCOVERY_LIMIT = 100;

function suggestion(label: string) {
  const cleaned = label
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N} &'()-]/gu, ' ')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/ +/g, ' ')
    .slice(0, 60);
  // Bridge display names often default to the phone number. Keep identifiers out of note titles.
  if (label.includes('@') || cleaned.replace(/\D/g, '').length >= 6) return 'Contact';
  return collectionSpec.shape.person.safeParse(cleaned).data ?? 'Contact';
}

function contacts(rows: Contact[], ignoreCase = false) {
  const found = new Map<string, Contact>();
  for (const { scope, person } of rows.slice(0, DISCOVERY_LIMIT)) {
    if (scope !== scope.trim() || !scope || scope.length > 254 || /\p{C}/u.test(scope)) continue;
    const id = ignoreCase ? scope.toLowerCase() : scope;
    if (!found.has(id)) found.set(id, { scope, person: suggestion(person) });
    if (found.size === CONTACT_LIMIT) break;
  }
  return [...found.values()];
}

export function feedContacts(entries: Entry[], since: number): Contact[] {
  const now = Date.now();
  return contacts(
    entries
      .map(({ sender, at }) => ({ scope: sender, person: sender, time: Date.parse(at) }))
      .filter((row) => row.time >= since && row.time <= now)
      .sort((a, b) => b.time - a.time),
  );
}

export interface Bridge {
  directory: string;
  port: number;
  pid?: number;
}
async function storeFile(bridge: Bridge, name: string) {
  const directory = join(bridge.directory, 'store');
  const path = join(directory, name);
  const info = await lstat(path);
  if (
    !(await lstat(bridge.directory)).isDirectory() ||
    !(await lstat(directory)).isDirectory() ||
    !info.isFile() ||
    info.nlink !== 1
  )
    throw new CollectionError('Choose a regular bridge directory without links.');
  return path;
}
const connection = z.object({
  connected: z.boolean(),
  paired: z.boolean(),
  qrCode: z.string().max(4096).nullish(),
  state: z.string(),
});
function checkedBridge(bridge: Bridge) {
  if (bridge.port !== 8080 && bridge.port !== 18743)
    throw new CollectionError('Unsupported bridge port.');
  return async () => {
    const path = await storeFile(bridge, '.bridge-token');
    if ((await lstat(path)).size > 128) throw new CollectionError('Invalid bridge token.');
    const token = (await readFile(path, 'utf8')).trim();
    if (!/^[0-9a-f]{64}$/i.test(token))
      throw new CollectionError('Use the current WhatsApp MCP bridge and its own token file.');
    return token;
  };
}

export async function bridgeStatus(bridge: Bridge, reconnect = false) {
  const result = await bridgeRequest(
    bridge,
    reconnect ? 'reconnect' : 'status',
    checkedBridge(bridge),
  );
  const parsed = connection.safeParse(result);
  if (!parsed.success) throw new CollectionError('Unexpected WhatsApp bridge status.');
  return parsed.data;
}

async function bridgeDatabase<T>(
  bridge: Bridge,
  name: 'messages.db' | 'whatsapp.db',
  read: (db: import('node:sqlite').DatabaseSync) => T,
) {
  const file = await storeFile(bridge, name);
  const { DatabaseSync }: typeof import('node:sqlite') = createRequire(import.meta.url)(
    'node:sqlite',
  );
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1500');
    return read(db);
  } finally {
    db.close();
  }
}

const directChat = /^\d+@(s\.whatsapp\.net|lid)$/;
export async function bridgeContacts(bridge: Bridge, since: number): Promise<Contact[]> {
  return bridgeDatabase(bridge, 'messages.db', (db) => {
    // Inspect headers only. Do not bring message body, sender or group details into setup.
    const rows = db
      .prepare(`SELECT m.chat_jid AS scope,substr(c.name,1,256) AS person
      FROM messages m LEFT JOIN chats c ON c.jid=m.chat_jid
      WHERE m.is_from_me=0 AND m.deleted_at IS NULL
        AND (m.chat_jid LIKE '%@s.whatsapp.net' OR m.chat_jid LIKE '%@lid')
        AND unixepoch(m.timestamp) BETWEEN ? AND ?
      ORDER BY unixepoch(m.timestamp) DESC, m.rowid DESC LIMIT ?`)
      .all(Math.ceil(since / 1000), Math.floor(Date.now() / 1000), DISCOVERY_LIMIT);
    return contacts(
      rows.flatMap(({ scope, person }) =>
        typeof scope === 'string' && directChat.test(scope)
          ? [{ scope, person: typeof person === 'string' ? person : '' }]
          : [],
      ),
    );
  });
}

export async function bridgeRows(bridge: Bridge, scope: string, since: number) {
  if (!directChat.test(scope)) throw new CollectionError('Choose a direct WhatsApp chat.');
  return bridgeDatabase(bridge, 'messages.db', (db) => {
    const rows = db
      .prepare(`SELECT id,chat_jid AS sender,substr(content,1,1500) AS text,unixepoch(timestamp) AS stamp
   FROM messages WHERE chat_jid=? AND is_from_me=0 AND deleted_at IS NULL AND trim(content) <> ''
   AND unixepoch(timestamp)>=? ORDER BY timestamp LIMIT 5001`)
      .all(scope, Math.floor(since / 1000));
    if (rows.length > 5000)
      throw new CollectionError('Too many messages. Choose a shorter time window.');
    return feed.parse(
      rows.map((r) => ({ ...r, at: new Date(Number(r.stamp) * 1000).toISOString() })),
    );
  });
}

// LIDs can be re-keyed to a different chat by the bridge during send.
// Only an exact phone JID has a stable, observable outgoing-message history.
export const directRecipient = /^[1-9]\d{0,14}@s\.whatsapp\.net$/;

export interface ReplyWindow {
  incoming: { id: string; at: number; text: string } | null;
  blocked: boolean;
  lastOwn: number;
  reason?: 'scope' | 'ambiguous' | 'deleted' | 'outgoing' | 'sender' | 'unsupported';
}

export async function replyWindow(
  bridge: Bridge,
  scope: string,
  since?: number,
): Promise<ReplyWindow> {
  if (!directRecipient.test(scope))
    return { incoming: null, blocked: true, lastOwn: 0, reason: 'scope' };
  if (since !== undefined && (!Number.isSafeInteger(since) || since < 0))
    throw new CollectionError('Invalid reply checkpoint.');
  return bridgeDatabase(bridge, 'messages.db', (db) => {
    // One SQLite snapshot. Do not discard an intervening sent/retracted/non-text row
    // and accidentally act on a previous message. Only return the latest inbound body.
    const row = db
      .prepare(`
      WITH scoped AS (
        SELECT rowid AS rid, CAST(round(unixepoch(timestamp,'subsec') * 1000) AS INTEGER) AS at,
          is_from_me AS own
        FROM messages WHERE chat_jid=?
      ), summary AS (
        SELECT max(at) AS latest, coalesce(max(at) FILTER (WHERE own=1),0) AS lastOwn,
          count(*) FILTER (WHERE at IS NULL) AS invalid,
          count(*) FILTER (WHERE at > ? AND own=0) AS inbound
        FROM scoped
      ), observed AS (
        SELECT rid,at,own,deleted_at IS NOT NULL AS deleted,sender IS ? AS reliable,
          quoted_message_id IS NOT NULL OR media_type IS NOT '' OR own IS NULL OR own NOT IN (0,1)
            OR typeof(content) <> 'text' OR trim(content) = '' OR content LIKE '📇 %'
            OR instr(content,char(0)) OR length(content)>16000
            OR length(id) NOT BETWEEN 1 AND 512 OR id IS NULL AS unsupported
        FROM scoped JOIN messages ON messages.rowid=rid
        WHERE at > ?
      )
      SELECT summary.*, own,deleted,reliable,unsupported,count(*) OVER () AS ties,
        EXISTS (SELECT 1 FROM observed WHERE deleted OR unsupported OR (own=0 AND NOT reliable)) AS mixed,
        CASE WHEN own=0 AND NOT deleted AND reliable AND NOT unsupported THEN
          (SELECT content FROM messages WHERE rowid=rid) END AS text,
        (SELECT id FROM messages WHERE rowid=rid) AS id
      FROM summary LEFT JOIN observed ON at=latest LIMIT 1
    `)
      .get(scope, since ?? null, scope.split('@')[0] ?? '', since ?? 0);
    if (!row || typeof row.lastOwn !== 'number')
      throw new CollectionError('Unreadable reply window.');
    const lastOwn = row.lastOwn;
    const blocked = (reason: NonNullable<ReplyWindow['reason']>): ReplyWindow => ({
      incoming: null,
      blocked: true,
      lastOwn,
      reason,
    });
    if (row.invalid || row.ties !== 1) return blocked('ambiguous');
    if (row.latest === null || (typeof row.latest === 'number' && row.latest <= (since ?? 0)))
      return { incoming: null, blocked: false, lastOwn };
    if (row.own === 1) return blocked('outgoing');
    if (row.deleted) return blocked('deleted');
    if (!row.reliable) return blocked('sender');
    if (
      row.unsupported ||
      row.mixed ||
      typeof row.id !== 'string' ||
      !row.id.trim() ||
      typeof row.text !== 'string' ||
      !row.text.trim() ||
      typeof row.latest !== 'number' ||
      row.latest <= 0 ||
      row.latest > Date.now()
    )
      return blocked('unsupported');
    if (typeof row.inbound !== 'number' || row.inbound > 1) return blocked('ambiguous');
    return { incoming: { id: row.id, at: row.latest, text: row.text }, blocked: false, lastOwn };
  });
}

export async function sendDirectReply(
  bridge: Bridge,
  scope: string,
  text: string,
  beforeSend: () => Promise<void>,
): Promise<void> {
  if (
    !directRecipient.test(scope) ||
    !text.trim() ||
    text.length > 4096 ||
    text.includes('\0') ||
    typeof beforeSend !== 'function'
  )
    throw new CollectionError('Choose a direct WhatsApp recipient and a text reply.');
  const result = await bridgeRequest(
    bridge,
    { recipient: scope, message: text, beforeSend },
    checkedBridge(bridge),
  );
  const confirmation = z.object({
    success: z.literal(true),
    message: z.literal(`Message sent to ${scope}`),
  });
  if (!confirmation.safeParse(result).success)
    throw new CollectionError('Reply delivery uncertain. Check WhatsApp before proceeding.');
}

const login = 'https://login.microsoftonline.com/common/oauth2/v2.0/';
const graph = 'https://graph.microsoft.com/v1.0/';
const permissions =
  'offline_access https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/User.Read';
const device = z.object({
  device_code: z.string(),
  user_code: z.string(),
  interval: z.number().optional(),
  expires_in: z.number(),
});
const tokens = z.object({ access_token: z.string(), refresh_token: z.string().optional() });
async function post(endpoint: string, params: Record<string, string>) {
  return fetch(login + endpoint, {
    method: 'POST',
    body: new URLSearchParams(params),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
}
export async function startOutlook(client: string) {
  if (!z.uuid().safeParse(client).success)
    throw new CollectionError('Enter a Microsoft Entra application (client) ID.');
  const result = await post('devicecode', { client_id: client, scope: permissions });
  if (!result.ok)
    throw new CollectionError(
      'Check the application ID and public client settings in Microsoft Entra.',
    );
  return device.parse(await result.json());
}

export async function microsoftToken(client: string, code: string, refresh = false) {
  const result = await post(
    'token',
    refresh
      ? { client_id: client, grant_type: 'refresh_token', refresh_token: code, scope: permissions }
      : {
          client_id: client,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: code,
        },
  );
  const body: unknown = await result.json();
  if (!result.ok) {
    const error = z.object({ error: z.string() }).safeParse(body).data?.error;
    if (!refresh && (error === 'authorization_pending' || error === 'slow_down')) return null;
    throw new CollectionError(
      'Microsoft access expired or was denied. Sign in again and check mail permissions.',
    );
  }
  return tokens.parse(body);
}
const inbox = `${graph}me/mailFolders/inbox/messages`;
async function graphGet(url: string, token: string, endpoint = inbox) {
  if (new URL(url).href.split('?')[0]?.toLowerCase() !== endpoint.toLowerCase())
    throw new CollectionError('Unexpected Microsoft paging address.');
  const result = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Prefer: 'IdType="ImmutableId"' },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  if (!result.ok)
    throw new CollectionError(
      result.status === 429
        ? 'Microsoft is busy. Retry later.'
        : 'Cannot read Outlook. Check permissions or sign in again.',
    );
  return result.json();
}
export async function microsoftAccount(token: string) {
  const data = z
    .object({ id: z.string(), userPrincipalName: z.string() })
    .parse(await graphGet(`${graph}me?$select=id,userPrincipalName`, token, `${graph}me`));
  return { account: digest(data.id), name: data.userPrincipalName };
}
const headerFields = 'receivedDateTime,from';
const header = z.object({
  receivedDateTime: z.string(),
  from: z.object({ emailAddress: z.object({ address: z.email(), name: z.string().nullish() }) }),
});
const headerPage = z.object({
  value: z.array(z.unknown()),
  '@odata.nextLink': z.string().optional(),
});

export async function outlookContacts(token: string, since: number): Promise<Contact[]> {
  const now = Date.now();
  const params = new URLSearchParams({
    $select: headerFields,
    $filter: `receivedDateTime ge ${new Date(since).toISOString()} and receivedDateTime le ${new Date(now).toISOString()}`,
    $top: String(DISCOVERY_LIMIT),
    $orderby: 'receivedDateTime desc',
  });
  let url = `${inbox}?${params}`;
  let remaining = DISCOVERY_LIMIT;
  const rows: Contact[] = [];
  for (let count = 0; count < 10 && remaining > 0; count++) {
    const data = headerPage.parse(await graphGet(url, token));
    for (const raw of data.value.slice(0, remaining)) {
      remaining--;
      const msg = header.safeParse(raw).data;
      if (!msg) continue;
      const time = Date.parse(msg.receivedDateTime);
      const { address, name } = msg.from.emailAddress;
      if (time >= since && time <= now) rows.push({ scope: address, person: name ?? '' });
    }
    const next = data['@odata.nextLink'];
    if (!next || remaining <= 0 || contacts(rows, true).length === CONTACT_LIMIT) break;
    // Never let a continuation silently turn a header-only preview into a full message read.
    const fields = new URL(next).searchParams;
    if (fields.getAll('$select').join(',') !== headerFields || fields.has('$expand'))
      throw new CollectionError('Unexpected Microsoft discovery fields. Retry contact discovery.');
    url = next;
  }
  return contacts(rows, true);
}

const page = z.object({
  value: z.array(
    z.object({
      id: z.string(),
      receivedDateTime: z.string(),
      subject: z.string().nullable(),
      bodyPreview: z.string().nullable(),
      from: z.object({ emailAddress: z.object({ address: z.string() }) }),
    }),
  ),
  '@odata.nextLink': z.string().optional(),
});
export async function readOutlook(token: string, sender: string, since: number) {
  const filter =
    'receivedDateTime ge ' +
    new Date(since).toISOString() +
    " and from/emailAddress/address eq '" +
    sender.replaceAll("'", "''") +
    "'";
  const params = new URLSearchParams({
    $select: 'id,receivedDateTime,from,subject,bodyPreview',
    $filter: filter,
    $top: '100',
    $orderby: 'receivedDateTime asc',
  });
  let url = `${inbox}?${params}`;
  const entries: Entry[] = [];
  for (let count = 0; count < 10; count++) {
    const data = page.parse(await graphGet(url, token));
    for (const msg of data.value) {
      const text = [msg.subject, msg.bodyPreview].filter(Boolean).join(' · ').trim();
      if (
        text &&
        msg.from.emailAddress.address.toLowerCase() === sender.toLowerCase() &&
        Date.parse(msg.receivedDateTime) >= since
      )
        entries.push({
          id: msg.id,
          at: msg.receivedDateTime,
          sender: msg.from.emailAddress.address,
          text,
        });
    }
    const next = data['@odata.nextLink'];
    if (!next) return entries;
    url = next;
  }
  throw new CollectionError('Too many matching emails. Narrow the time window.');
}

/** Bind a collection to a single paired identity. Never read private keys. */
export async function bridgeAccount(bridge: Bridge) {
  return bridgeDatabase(bridge, 'whatsapp.db', (db) => {
    const rows = db.prepare('SELECT jid FROM whatsmeow_device LIMIT 2').all();
    const id = rows[0]?.jid;
    const phone =
      typeof id === 'string'
        ? /^([1-9]\d{0,14})(?::\d+)?@s\.whatsapp\.net$/.exec(id)?.[1]
        : undefined;
    if (rows.length !== 1 || !phone)
      throw new CollectionError('Choose a bridge with exactly one linked account.');
    return digest(phone);
  });
}
