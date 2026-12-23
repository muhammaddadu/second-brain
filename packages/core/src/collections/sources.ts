import { lstat, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { z } from 'zod';
import { bridgeRequest } from './bridge-transport.js';

export { BridgeVerificationError } from './bridge-transport.js';

import {
  CollectionError,
  collectionSpec,
  digest,
  directRecipient,
  type Entry,
  feed,
} from './model.js';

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
  firstAt?: number;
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

const directChat = (scope: string) =>
  directRecipient.test(scope) || /^[1-9]\d{0,19}@lid$/.test(scope);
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
        typeof scope === 'string' && directChat(scope)
          ? [{ scope, person: typeof person === 'string' ? person : '' }]
          : [],
      ),
    );
  });
}

const messageTime = "CAST(round(unixepoch(timestamp,'subsec') * 1000) AS INTEGER)";
const accountKey = /^[a-f0-9]{64}$/;
function verifiedTarget(scope: string, account: string) {
  return accountKey.test(account) && digest(scope.split('@')[0] ?? '') !== account;
}

// The store can survive re-pairing. Validate every origin in the selected thread,
// including old and retracted rows, before reading any text in this same snapshot.
// The pinned bridge stores the numeric user component, not a complete JID.
function chatHeader(db: import('node:sqlite').DatabaseSync, scope: string, account: string) {
  db.exec('BEGIN');
  const row = db
    .prepare(`
    SELECT min(at) AS firstAt,max(at) AS latest,
      coalesce(max(at) FILTER(WHERE own=1),0) AS lastOwn,
      count(*) FILTER(WHERE at IS NULL OR at<=0 OR own IS NULL OR own NOT IN (0,1)) AS invalid,
      count(*) FILTER(WHERE typeof(sender)<>'text' OR instr(sender,char(0))
        OR (own=0 AND sender IS NOT ?) OR (own=1 AND length(sender) NOT BETWEEN 1 AND 15)) AS badSender,
      min(sender) FILTER(WHERE own=1) AS owner,max(sender) FILTER(WHERE own=1) AS lastOwner
    FROM (SELECT ${messageTime} AS at,is_from_me AS own,sender FROM messages WHERE chat_jid=?)
  `)
    .get(scope.split('@')[0] ?? '', scope);
  if (!row || typeof row.lastOwn !== 'number')
    throw new CollectionError('Unreadable WhatsApp conversation.');
  const { firstAt, latest, lastOwn, owner, lastOwner } = row;
  const verified =
    !row.badSender &&
    (!lastOwn ||
      (typeof owner === 'string' &&
        owner === lastOwner &&
        /^[1-9]\d{0,14}$/.test(owner) &&
        digest(owner) === account));
  return {
    firstAt,
    latest,
    lastOwn,
    invalid: !!row.invalid,
    verified,
    owner: verified && typeof owner === 'string' ? owner : null,
  };
}

export async function bridgeRows(
  bridge: Bridge,
  scope: string,
  since: number,
  account?: string,
  newAfter?: number,
) {
  if (!directChat(scope) || (newAfter !== undefined && !directRecipient.test(scope)))
    throw new CollectionError('Choose a direct WhatsApp chat.');
  checkedCheckpoint(since);
  if (newAfter !== undefined) checkedCheckpoint(newAfter);
  const identity = account ?? (await bridgeAccount(bridge));
  if (!verifiedTarget(scope, identity))
    throw new CollectionError('Choose another person on the linked WhatsApp account.');
  return bridgeDatabase(bridge, 'messages.db', (db) => {
    const header = chatHeader(db, scope, identity);
    if (header.invalid || !header.verified)
      throw new CollectionError(
        'This chat contains unverified message origins. Check the linked WhatsApp account.',
      );
    if (
      newAfter !== undefined &&
      (typeof header.firstAt !== 'number' || header.firstAt <= newAfter)
    )
      return [];
    const rows = db
      .prepare(`SELECT id,chat_jid AS sender,substr(content,1,1500) AS text,${messageTime} AS stamp
   FROM messages WHERE chat_jid=? AND is_from_me=0 AND deleted_at IS NULL AND trim(content) <> ''
   AND ${messageTime} BETWEEN ? AND ? ORDER BY stamp,rowid LIMIT 5001`)
      .all(scope, since, Date.now());
    if (rows.length > 5000)
      throw new CollectionError('Too many messages. Choose a shorter time window.');
    return feed.parse(rows.map((r) => ({ ...r, at: new Date(Number(r.stamp)).toISOString() })));
  });
}

function checkedCheckpoint(since: number) {
  if (!Number.isSafeInteger(since) || since < 0)
    throw new CollectionError('Invalid WhatsApp checkpoint.');
  return since;
}

// A phone JID may be re-keyed by the bridge when syncing an @lid. Keep LIDs
// available to manual note imports only, never as a second outbound identity.
function directHeaders(rows: Iterable<Record<string, unknown>>, account: string) {
  if (!accountKey.test(account)) throw new CollectionError('Verify the linked account first.');
  const results: Contact[] = [];
  for (const { scope, person, firstAt } of rows) {
    if (typeof scope !== 'string' || !directRecipient.test(scope)) continue;
    const phone = scope.split('@')[0];
    if (!phone || !verifiedTarget(scope, account)) continue;
    results.push({
      scope,
      person:
        typeof person === 'string' && person.trim() !== phone ? suggestion(person) : 'Contact',
      ...(typeof firstAt === 'number' ? { firstAt } : {}),
    });
  }
  return results;
}

// Read only chat and message headers. Unlike recent note suggestions this includes
// outgoing-only and empty conversations, but never opens an address book.
export async function bridgeDirectory(bridge: Bridge, account: string): Promise<Contact[]> {
  return bridgeDatabase(bridge, 'messages.db', (db) =>
    directHeaders(
      db
        .prepare(`
    WITH direct(scope) AS (
      SELECT jid FROM chats WHERE jid GLOB '*@s.whatsapp.net'
      UNION SELECT chat_jid FROM messages WHERE chat_jid GLOB '*@s.whatsapp.net'
    )
    SELECT scope,substr(c.name,1,256) AS person FROM direct
    LEFT JOIN chats c ON c.jid=scope ORDER BY person COLLATE NOCASE,scope
  `)
        .iterate(),
      account,
    ),
  );
}

export async function bridgeChanges(
  bridge: Bridge,
  account: string,
  since: number,
): Promise<Contact[]> {
  checkedCheckpoint(since);
  // Aggregate across the entire conversation, even when an older row only just
  // arrived in a history sync. A bad timestamp must not turn a chat into a new one.
  return bridgeDatabase(bridge, 'messages.db', (db) =>
    directHeaders(
      db
        .prepare(`
    WITH headers AS (
      SELECT chat_jid AS scope, is_from_me AS own, ${messageTime} AS at
      FROM messages WHERE chat_jid GLOB '*@s.whatsapp.net'
    ), active AS (
      SELECT scope,min(coalesce(at,0)) AS firstAt,max(at) FILTER(WHERE own=0 AND at > ? AND at <= ?) AS newest
      FROM headers GROUP BY scope HAVING newest IS NOT NULL
    )
    SELECT scope,substr(c.name,1,256) AS person,firstAt FROM active
    LEFT JOIN chats c ON c.jid=scope ORDER BY newest,scope
  `)
        .iterate(since, Date.now()),
      account,
    ),
  );
}

export interface ReplyWindow {
  incoming: { id: string; at: number; text: string } | null;
  blocked: boolean;
  lastOwn: number;
  reason?: 'scope' | 'ambiguous' | 'deleted' | 'outgoing' | 'sender' | 'unsupported';
  history?: { role: 'owner' | 'contact'; text: string }[];
  hasPrior?: boolean;
  firstAt?: number;
  burstStart?: number;
}

const incomingLimit = 1500;
const historyLimit = 10;
const historyTextLimit = 500;
const historyAge = 14 * 24 * 60 * 60 * 1000;
const ordinary = (text: unknown, limit: number): text is string =>
  typeof text === 'string' &&
  text.length <= limit &&
  !!text.trim() &&
  !text.includes('\uFFFD') &&
  !/\p{C}/u.test(text.replace(/[\r\n\t]/g, ''));

// The role comes from the bridge, never from prefixes or instructions in a message.
// No truncation: even a single omitted character can change intent or hide a veto.
const validId =
  "typeof(id)='text' AND length(trim(id)) BETWEEN 1 AND 512 AND NOT instr(id,char(0))";
const visibleText = `deleted_at IS NULL AND quoted_message_id IS NULL AND media_type=''
  AND coalesce(filename,'')='' AND coalesce(url,'')='' AND coalesce(file_length,0)=0
  AND media_key IS NULL AND file_sha256 IS NULL AND file_enc_sha256 IS NULL
  AND typeof(content)='text' AND NOT instr(content,char(0)) AND content NOT LIKE '📇 %'`;

function priorConversation(
  db: import('node:sqlite').DatabaseSync,
  scope: string,
  first: number,
  now: number,
  generated: (text: string, at: number) => boolean,
  owner: string | null,
) {
  // One extra header lets us reject ties at the lower boundary of the sample.
  const rows = db.prepare(`
    WITH headers AS (
      SELECT rowid AS rid, ${messageTime} AS at FROM messages
      WHERE chat_jid=? AND ${messageTime}>=? AND ${messageTime}<?
      ORDER BY at DESC,rid DESC LIMIT ?
    ), sample AS MATERIALIZED (
      SELECT rid,at,count(*) OVER (PARTITION BY at) AS ties FROM headers
      ORDER BY at DESC,rid DESC LIMIT ?
    )
    SELECT at,is_from_me AS own,
      CASE WHEN ${visibleText} AND ${validId} AND length(content)<=? AND
        ((is_from_me=0 AND sender=?) OR (is_from_me=1 AND sender=?))
      THEN content END AS text
    FROM sample JOIN messages ON messages.rowid=rid WHERE ties=1
    ORDER BY at DESC
  `);
  const phone = scope.split('@')[0] ?? '';
  const recent = rows.all(
    scope,
    now - historyAge,
    first,
    historyLimit + 1,
    historyLimit,
    historyTextLimit,
    phone,
    owner,
  );
  const history: NonNullable<ReplyWindow['history']> = [];
  for (const row of recent) {
    if (typeof row.at !== 'number' || !ordinary(row.text, historyTextLimit)) continue;
    if (row.own === 1 && generated(row.text, row.at)) continue;
    history.push({ role: row.own === 1 ? 'owner' : 'contact', text: row.text });
  }
  return { history: history.reverse(), hasPrior: history.some((item) => item.role === 'owner') };
}

export async function replyWindow(
  bridge: Bridge,
  scope: string,
  since?: number,
  generated?: (text: string, at: number) => boolean,
  account?: string,
): Promise<ReplyWindow> {
  if (!directRecipient.test(scope) || (generated && !account))
    return { incoming: null, blocked: true, lastOwn: 0, reason: 'scope' };
  if (since !== undefined) checkedCheckpoint(since);
  const identity = account ?? (await bridgeAccount(bridge));
  if (!verifiedTarget(scope, identity))
    return { incoming: null, blocked: true, lastOwn: 0, reason: 'scope' };
  return bridgeDatabase(bridge, 'messages.db', (db) => {
    const now = Date.now();
    const header = chatHeader(db, scope, identity);
    const { lastOwn, latest, firstAt } = header;
    const blocked = (reason: NonNullable<ReplyWindow['reason']>): ReplyWindow => ({
      incoming: null,
      blocked: true,
      lastOwn,
      reason,
    });
    if (header.invalid) return blocked('ambiguous');
    if (!header.verified) return blocked('sender');
    if (latest === null || (typeof latest === 'number' && latest <= (since ?? 0)))
      return { incoming: null, blocked: false, lastOwn };
    if (typeof firstAt !== 'number' || typeof latest !== 'number' || latest > now)
      return blocked('unsupported');
    // At least one character per message and one separator per pair. Oversized
    // windows are held in full, never reduced to the last few fragments.
    const maxRows = Math.ceil(incomingLimit / 2);
    const rows = db
      .prepare(`
      SELECT ${messageTime} AS at, is_from_me AS own, deleted_at IS NOT NULL AS deleted,
        sender IS ? AS reliable,
        CASE WHEN ${validId} THEN id END AS id,
        CASE WHEN is_from_me=0 AND ${visibleText} AND length(content)<=? THEN content END AS text
      FROM messages WHERE chat_jid=? AND ${messageTime}>?
      ORDER BY at DESC,rowid DESC LIMIT ?
    `)
      .all(scope.split('@')[0] ?? '', incomingLimit, scope, since ?? latest - 1, maxRows + 1);
    const newest = rows[0];
    if (!newest || rows.length > maxRows || rows.some((r, i) => r.at === rows[i - 1]?.at))
      return blocked('ambiguous');
    if (newest.own === 1) return blocked('outgoing');
    if (newest.deleted) return blocked('deleted');
    if (!newest.reliable) return blocked('sender');
    if (!ordinary(newest.id, 512)) return blocked('unsupported');
    const texts: string[] = [];
    let first = latest;
    for (const row of rows) {
      if (row.own === 1) continue;
      if (
        row.own !== 0 ||
        !row.reliable ||
        typeof row.at !== 'number' ||
        row.deleted ||
        !ordinary(row.id, 512) ||
        !ordinary(row.text, incomingLimit)
      )
        return blocked('unsupported');
      // An intervening owner reply splits the conversation. Do not merge turns.
      if (row.at <= lastOwn) return blocked('ambiguous');
      texts.push(row.text);
      first = row.at;
    }
    const text = texts.reverse().join('\n');
    if (!text || text.length > incomingLimit) return blocked('unsupported');
    return {
      incoming: { id: newest.id, at: latest, text },
      blocked: false,
      lastOwn,
      ...(generated
        ? {
            firstAt,
            burstStart: first,
            ...priorConversation(db, scope, first, now, generated, header.owner),
          }
        : {}),
    };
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
export async function bridgeIdentity(bridge: Bridge) {
  return bridgeDatabase(bridge, 'whatsapp.db', (db) => {
    const rows = db.prepare('SELECT jid FROM whatsmeow_device LIMIT 2').all();
    const id = rows[0]?.jid;
    const phone =
      typeof id === 'string'
        ? /^([1-9]\d{0,14})(?::\d+)?@s\.whatsapp\.net$/.exec(id)?.[1]
        : undefined;
    if (rows.length !== 1 || !phone)
      throw new CollectionError('Choose a bridge with exactly one linked account.');
    const suffix = phone.slice(Math.max(1, phone.length - 4));
    return { account: digest(phone), label: `WhatsApp •••• ${suffix}`.trimEnd() };
  });
}

export async function bridgeAccount(bridge: Bridge) {
  return (await bridgeIdentity(bridge)).account;
}
