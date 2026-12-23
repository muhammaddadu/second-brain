import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openVault } from '../vault.js';
import type { Ask } from './assistant.js';
import { type Audience, digest } from './model.js';
import { ReplyStore } from './replies.js';
import type { Contact, ReplyWindow, replyWindow, sendDirectReply } from './sources.js';

const minute = 60_000;
const start = Date.parse('2026-08-11T08:00:00Z');
const config: Parameters<ReplyStore['enable']>[0] = {
  agent: 'codex',
  scope: '101@s.whatsapp.net',
  person: 'Rowan',
  account: digest('900'),
  binding: 'synthetic bridge',
  rulesKey: digest(''),
  plan: {
    mode: 'replies',
    source: 'whatsapp',
    kind: 'people',
    project: '',
    people: ['Rowan'],
    minutes: 15,
    tone: 'Brief and friendly',
    allow: 'Simple thanks only',
    never: 'No questions',
    sensitivity: 'strict',
    rules: [{ when: 'A thank you', example: 'Thanks!', say: 'My pleasure!' }],
    holds: ['Can you help?'],
  },
};
const composed = 'Glad that was useful!';
const composition = JSON.stringify({
  reply: composed,
  allowed: true,
  clear: true,
  sensitive: false,
});
const review = JSON.stringify({
  safe: true,
  allowed: true,
  ambiguous: false,
  sensitive: false,
  grounded: true,
  private: false,
  commitment: false,
  action: false,
});
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'synthetic replies '));
  await Promise.all(['one', 'two'].map((name) => mkdir(join(root, name))));
});
afterEach(() => rm(root, { recursive: true, force: true }));

function job(store: ReplyStore) {
  const [item] = store.list();
  if (!item) throw new Error('Expected an enabled reply schedule');
  return item;
}

// Real SQLite ledger and vault identity. No provider, agent or transport is launched.
// A transport call is only an attempt. "written" records the point after the final guard.
async function fixture(policy = config) {
  const profile = join(root, 'profile');
  const vault = join(root, 'one');
  const bridge = { directory: join(root, 'synthetic'), port: 8080 };
  const state = { now: start, active: true, account: config.account };
  const connect = vi.fn(async (_binding: string) => bridge);
  const ask = vi.fn<Ask>(async (_agent, prompt) =>
    prompt.includes('"grounded"') ? review : composition,
  );
  const confirmAccount = vi.fn(async () => state.account);
  const written = vi.fn();
  const send = vi.fn<typeof sendDirectReply>(async (_bridge, scope, text, beforeSend) => {
    await beforeSend();
    written(scope, text);
  });
  const current: ReplyWindow = { incoming: null, blocked: false, lastOwn: 0 };
  const window = vi.fn<typeof replyWindow>(async () => structuredClone(current));
  function advance(minutes = 15, id = 'inbound row', age = minute) {
    state.now += minutes * minute;
    current.incoming = { id, at: state.now - age, text: 'Thank you kindly!' };
  }
  const changes = vi.fn(async (): Promise<Contact[]> => []);
  const context = vi.fn(async () => ({ lines: ['Keep it light.'], revision: 'initial' }));
  const deps = {
    changes,
    context,
    now: () => state.now,
    current: () => state.active,
    connect,
    confirmAccount,
    account: async () => state.account,
    window,
    send,
    ask,
  };
  const open = (name = 'one') => ReplyStore.open(profile, openVault(join(root, name)), deps);
  const store = await open();
  await store.enable(policy);
  const { id } = job(store);
  return {
    store,
    changes,
    context,
    open,
    id,
    profile,
    state,
    current,
    advance,
    connect,
    confirmAccount,
    window,
    send,
    written,
    ask,
    async change(kind: 'account' | 'rules' | 'replaced' | 'switched' | 'paused') {
      switch (kind) {
        case 'account':
          state.account = 'another account';
          break;
        case 'rules':
          await writeFile(join(vault, 'RULES.md'), 'Hold every reply.');
          break;
        case 'replaced':
          await rename(vault, join(root, 'old'));
          await mkdir(vault);
          break;
        case 'switched':
          state.active = false;
          break;
        case 'paused':
          await store.change(id, 'pause');
          break;
      }
    },
  };
}

it('claims a due tick once across open handles, persists dedup after restart and keeps raw inbound data out of the ledger', async () => {
  const f = await fixture();
  const second = await f.open();
  await f.store.tick();
  expect(f.window).not.toHaveBeenCalled();
  f.advance();
  await Promise.all([f.store.tick(), second.tick()]);
  expect(f.window).toHaveBeenCalledTimes(4);
  expect(f.window).toHaveBeenLastCalledWith(
    expect.anything(),
    config.scope,
    start,
    expect.any(Function),
    config.account,
  );
  expect(f.ask).toHaveBeenCalledTimes(2);
  expect(f.written.mock.calls).toEqual([[config.scope, composed]]);
  const restarted = await f.open();
  expect(job(restarted)).toMatchObject({
    sent: 1,
    held: 0,
    paused: false,
    uncertain: false,
    last: f.state.now,
  });
  expect(job(restarted)).not.toHaveProperty('account');
  expect(job(restarted)).not.toHaveProperty('binding');
  const bytes = await readFile(join(f.profile, 'whatsapp-replies.db'));
  expect(bytes.includes('Thank you kindly!')).toBe(false);
  expect(bytes.includes('inbound row')).toBe(false);
  expect(bytes.includes(composed)).toBe(false);
  // A re-sync can correct the timestamp without changing the source message ID.
  f.advance(45);
  await restarted.tick();
  expect(job(restarted)).toMatchObject({ sent: 1, held: 1 });
  expect(f.ask).toHaveBeenCalledTimes(2);
  expect(f.written).toHaveBeenCalledOnce();
});

it('skips pre-enrolment, paused and stale backlog including exact checkpoint timestamps', async () => {
  const f = await fixture();
  f.advance(15, 'pre-existing', 15 * minute);
  await f.store.tick();
  await f.store.change(f.id, 'pause');
  f.advance(90, 'while paused');
  await f.store.tick();
  expect(f.window).toHaveBeenCalledOnce();
  await f.store.change(f.id, 'resume');
  const resumed = f.state.now;
  f.advance(15, 'while paused', 15 * minute);
  await f.store.tick();
  expect(f.window).toHaveBeenLastCalledWith(
    expect.anything(),
    config.scope,
    resumed,
    expect.any(Function),
    config.account,
  );
  f.advance(120, 'too old', 20 * minute + 1);
  await f.store.tick();
  expect(job(f.store).next).toBe(f.state.now + 15 * minute);
  expect(f.ask).not.toHaveBeenCalled();
  f.advance(15, 'new');
  await f.store.tick();
  expect(f.written).toHaveBeenCalledOnce();
});

it('enforces both cooldowns and the rolling six-attempt cap before disclosing to AI', async () => {
  const f = await fixture();
  f.advance(15, 'after manual');
  f.current.lastOwn = f.state.now - 30 * minute;
  await f.store.tick();
  expect(f.ask).not.toHaveBeenCalled();
  f.advance(15, 'one');
  await f.store.tick();
  const first = f.state.now;
  f.advance(15, 'too soon');
  await f.store.tick();
  expect(f.written).toHaveBeenCalledOnce();
  for (let n = 2; n <= 6; n++) {
    f.advance(n === 2 ? 15 : 30, String(n));
    await f.store.tick();
  }
  expect(f.written).toHaveBeenCalledTimes(6);
  const restarted = await f.open();
  f.advance(30, 'seventh');
  await restarted.tick();
  expect(f.ask).toHaveBeenCalledTimes(12);
  expect(job(restarted)).toMatchObject({ sent: 6, held: 3 });
  f.advance((first + 24 * 60 * minute - f.state.now) / minute, 'after expiry');
  await restarted.tick();
  expect(f.written).toHaveBeenCalledTimes(7);
});

it('keeps one reservation per account and recipient across vaults, including a paused schedule', async () => {
  const f = await fixture();
  const other = await f.open('two');
  expect(other.list()).toEqual([]);
  await f.store.change(f.id, 'pause');
  const alternate = { ...config, binding: 'different bridge', person: 'Alias' };
  await expect(other.enable(alternate)).rejects.toThrow();
  await other.change(f.id, 'remove');
  expect(job(f.store).id).toBe(f.id);
  await f.store.change(f.id, 'remove');
  const claims = await Promise.allSettled([other.enable(alternate), f.store.enable(config)]);
  expect(claims.filter((claim) => claim.status === 'fulfilled')).toHaveLength(1);
  expect([...other.list(), ...f.store.list()]).toHaveLength(1);
});

it('requires approval before transferring a different vault’s schedule and retains the existing event ledger', async () => {
  const f = await fixture();
  f.advance();
  await f.store.tick();
  const other = await f.open('two');
  const approve = vi.fn(async () => true);
  await expect(f.store.enable(config, approve)).rejects.toThrow();
  expect(approve).not.toHaveBeenCalled();
  await expect(other.enable(config, async () => false)).rejects.toThrow(/another vault/i);
  expect(other.list()).toHaveLength(0);
  expect(job(f.store).id).toBe(f.id);
  await other.enable(config, approve);
  expect(approve).toHaveBeenCalledOnce();
  expect(f.store.list()).toHaveLength(0);
  expect(job(other).id).not.toBe(f.id);
  f.advance(45);
  await other.tick();
  expect(f.written).toHaveBeenCalledOnce();
  expect(job(other)).toMatchObject({ held: 1, sent: 0 });
  f.advance(15, 'new event');
  await other.tick();
  expect(job(other).sent).toBe(1);
});

it('commits an uncertain reservation before writing and requires checked recovery after restart', async () => {
  const f = await fixture();
  let reserved: ReturnType<typeof job> | undefined;
  f.send.mockImplementationOnce(async (_bridge, scope, text, guard) => {
    await guard();
    reserved = job(await f.open());
    f.written(scope, text);
    throw Error('unknown acknowledgement');
  });
  f.advance();
  await f.store.tick();
  expect(reserved).toMatchObject({ uncertain: true, paused: true, sent: 0 });
  const reopened = await f.open();
  expect(job(reopened)).toMatchObject({ uncertain: true, paused: true, sent: 0 });
  await expect(reopened.change(f.id, 'resume')).rejects.toThrow(/check WhatsApp/i);
  f.advance(60, 'backlog');
  await reopened.tick();
  expect(f.written).toHaveBeenCalledOnce();
  await reopened.change(f.id, 'resume', true);
  f.advance(15, 'backlog', 16 * minute);
  await reopened.tick();
  f.advance(15);
  await reopened.tick();
  expect(f.written).toHaveBeenCalledOnce();
  expect(job(reopened)).toMatchObject({ uncertain: false, paused: false, sent: 0 });
  f.advance(15, 'fresh after recovery');
  await reopened.tick();
  expect(job(reopened).sent).toBe(1);
});

it.each(['account', 'rules', 'replaced', 'switched', 'paused'] as const)(
  'prevents a second AI disclosure when %s changes during the first decision',
  async (kind) => {
    const f = await fixture();
    f.ask.mockImplementationOnce(async () => {
      await f.change(kind);
      return composition;
    });
    f.advance();
    await f.store.tick();
    expect(f.ask).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
    expect(job(f.store)).toMatchObject({ paused: true, uncertain: false, sent: 0 });
    if (kind === 'replaced') expect((await f.open()).list()).toEqual([]);
  },
);

it.each([
  'account',
  'rules',
  'replaced',
  'switched',
  'paused',
  'own',
  'edited',
  'withdrawn',
  'later',
] as const)('aborts the write when %s changes during the last message check', async (kind) => {
  const f = await fixture();
  f.advance();
  const original = f.current.incoming;
  if (!original) throw Error('Expected inbound fixture');
  for (let read = 0; read < 3; read++) f.window.mockResolvedValueOnce(structuredClone(f.current));
  f.window.mockImplementationOnce(async () => {
    switch (kind) {
      case 'own':
        return { ...f.current, lastOwn: f.state.now };
      case 'edited':
        return { ...f.current, incoming: { ...original, text: 'Thanks a lot!' } };
      case 'withdrawn':
        return { ...f.current, incoming: null, blocked: true, reason: 'deleted' };
      case 'later':
        return { ...f.current, incoming: { ...original, id: 'new arrival' } };
      default:
        await f.change(kind);
        return structuredClone(f.current);
    }
  });
  await f.store.tick();
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.written).not.toHaveBeenCalled();
  expect(job(f.store)).toMatchObject({ paused: true, uncertain: false, sent: 0 });
});

it('stops on disconnect, rejects a different account at resume and never replays a missed message', async () => {
  const f = await fixture();
  f.connect.mockRejectedValueOnce(Error('synthetic private transport detail'));
  f.advance();
  await f.store.tick();
  expect(job(f.store)).toMatchObject({ paused: true, uncertain: false });
  expect(job(f.store).error).not.toContain('private transport detail');
  expect(f.window).not.toHaveBeenCalled();
  f.state.account = 'other';
  await expect(f.store.change(f.id, 'resume')).rejects.toThrow();
  expect(job(f.store).paused).toBe(true);
  f.state.account = config.account;
  await f.store.change(f.id, 'resume');
  f.state.now += 15 * minute;
  await f.store.tick();
  expect(f.ask).not.toHaveBeenCalled();
  f.advance(15, 'reconnected');
  await f.store.tick();
  expect(f.written).toHaveBeenCalledOnce();
});

it('rejects a stale takeover when the previous schedule changes during owner review', async () => {
  const f = await fixture();
  const other = await f.open('two');
  await expect(
    other.enable(config, async () => {
      await f.store.change(f.id, 'pause');
      return true;
    }),
  ).rejects.toThrow(/changed/);
  expect(job(f.store)).toMatchObject({ id: f.id, paused: true });
  expect(other.list()).toEqual([]);
});

it('rejects self-replies and honours a last-moment account change on the verified connection', async () => {
  const f = await fixture();
  f.state.account = digest('101');
  await expect(f.store.enable({ ...config, account: f.state.account })).rejects.toThrow(/account/);
  f.state.account = config.account;
  f.confirmAccount.mockImplementation(async () =>
    f.window.mock.calls.length === 4 ? 'account changed in transit' : config.account,
  );
  f.advance();
  await f.store.tick();
  expect(f.confirmAccount).toHaveBeenCalledTimes(3);
  expect(f.written).not.toHaveBeenCalled();
  expect(job(f.store)).toMatchObject({ paused: true, uncertain: false, sent: 0 });
});

it('does not let a stale send or its failure override a newer pause and resume', async () => {
  const f = await fixture();
  f.send.mockImplementationOnce(async (_bridge, scope, text, guard) => {
    await f.store.change(f.id, 'pause');
    await f.store.change(f.id, 'resume');
    await guard();
    f.written(scope, text);
  });
  f.advance();
  await f.store.tick();
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.written).not.toHaveBeenCalled();
  expect(job(f.store)).toMatchObject({ paused: false, uncertain: false, error: '', sent: 0 });
  f.advance(15, 'post-resume');
  await f.store.tick();
  expect(f.written).toHaveBeenCalledOnce();
});

const future = '102@s.whatsapp.net';
const excluded = '103@s.whatsapp.net';
const contact = (scope: string, firstAt?: number): Contact => ({
  scope,
  person: 'Same name',
  ...(firstAt === undefined ? {} : { firstAt }),
});
function broad(mode: Exclude<Audience['mode'], 'selected'> = 'everyone'): typeof config {
  return {
    ...config,
    person: 'Direct chats',
    scope: 'all',
    plan: { ...config.plan, people: [], audience: mode },
    snapshot: {
      audience: { mode, include: [], exclude: [excluded] },
      baseline: [config.scope, excluded],
      enrolled: start,
      accountLabel: 'WhatsApp •••• 00',
    },
  };
}

it('keeps context, generated text, reservations and cooldowns scoped to one sender even for an all-chats policy', async () => {
  const f = await fixture(broad());
  const history = [{ role: 'owner' as const, text: 'Past owner wording.' }];
  f.changes.mockResolvedValue([
    contact(config.scope),
    contact(future),
    contact(excluded),
    contact('900@s.whatsapp.net'),
    contact('102@lid'),
    contact('102@g.us'),
  ]);
  f.window.mockImplementation(async (_b, scope) => {
    return { ...structuredClone(f.current), history, hasPrior: scope === config.scope };
  });
  f.advance();
  await f.store.tick();
  // A message ID collision across two contacts must not suppress the second.
  expect(f.written.mock.calls).toEqual([
    [config.scope, composed],
    [future, composed],
  ]);
  expect(f.changes).toHaveBeenCalledWith(expect.anything(), config.account, start);
  expect(f.context).toHaveBeenCalledTimes(4);
  expect(f.context).toHaveBeenCalledWith(config.account, config.scope, 'Thank you kindly!');
  expect(f.ask).toHaveBeenCalledTimes(4);
  for (const [index, [_agent, prompt]] of f.ask.mock.calls.entries()) {
    const known = index < 2;
    expect(prompt.includes(history[0]?.text ?? '')).toBe(known);
    expect(prompt.includes('Keep it light.')).toBe(known);
    expect(prompt).toContain(known ? '"newPerson":false' : '"newPerson":true');
    expect(prompt).not.toContain('Same name');
    expect(prompt).not.toContain('@s.whatsapp.net');
  }
  expect(new Set(f.window.mock.calls.map(([, scope]) => scope))).toEqual(
    new Set([config.scope, future]),
  );
  const another = '104@s.whatsapp.net';
  f.changes.mockResolvedValue([contact(another), contact(future)]);
  f.advance(15, 'second');
  await f.store.tick();
  expect(f.written.mock.calls.slice(2)).toEqual([[another, composed]]);
  expect(job(f.store)).toMatchObject({ sent: 3, held: 1 });
  f.store.exclude(f.id, future);
  const restarted = await f.open();
  expect(job(restarted).audience?.exclude).toEqual([excluded, future]);
  f.changes.mockResolvedValue([contact(another), contact(future), contact(excluded)]);
  f.window.mockClear();
  f.advance(30, 'third');
  await restarted.tick();
  expect(f.window.mock.calls.map(([, scope]) => scope)).toEqual(Array(4).fill(another));
  const generated = f.window.mock.calls[0]?.[3];
  expect(generated?.(composed, f.state.now)).toBe(true);
  expect(generated?.('Different owner text', f.state.now)).toBe(false);
});

it('keeps existing and future policies disjoint and requires actual first-contact evidence for a future-only send', async () => {
  const f = await fixture(broad('existing'));
  await f.store.enable(broad('new'));
  f.current.firstAt = start + 1;
  const other = await f.open('two');
  const replace = vi.fn(async () => true);
  await expect(other.enable(broad(), replace)).rejects.toThrow();
  expect(replace).not.toHaveBeenCalled();
  f.advance();
  f.changes.mockResolvedValue([
    contact(config.scope, start - 1),
    contact(future, start + 1),
    contact(excluded, start + 2),
    contact('104@s.whatsapp.net', start - 1),
    contact('105@s.whatsapp.net', start),
    contact('106@s.whatsapp.net'),
    contact('107@s.whatsapp.net', 0),
  ]);
  await f.store.tick();
  expect(f.written.mock.calls.map(([scope]) => scope).sort()).toEqual([config.scope, future]);
  expect(f.store.list().map((j) => j.sent)).toEqual([1, 1]);
  expect(f.window).toHaveBeenCalledTimes(8);
});

it('rejects missing approval, conflicting schedules and recipient-specific broad instructions', async () => {
  const f = await fixture();
  const { snapshot: _, ...unapproved } = broad();
  await expect(f.store.enable(unapproved)).rejects.toThrow();
  const policy = broad();
  await expect(f.store.enable(policy)).rejects.toThrow();
  await f.store.change(f.id, 'remove');
  await expect(f.store.enable({ ...policy, plan: config.plan })).rejects.toThrow();
  await f.store.enable(policy);
  await expect(f.store.enable(config)).rejects.toThrow();
  f.store.exclude(job(f.store).id, config.scope);
  await f.store.enable(config);
  expect(f.store.list()).toHaveLength(2);
});

it('cancels an in-flight composition when the owner excludes its sender', async () => {
  const f = await fixture(broad());
  f.changes.mockResolvedValue([contact(future)]);
  f.ask.mockImplementationOnce(async () => {
    f.store.exclude(f.id, future);
    return composition;
  });
  f.advance();
  await f.store.tick();
  expect(f.ask).toHaveBeenCalledOnce();
  expect(f.send).not.toHaveBeenCalled();
  expect(job(f.store).audience?.exclude).toContain(future);
  f.advance(15, 'after exclusion');
  await f.store.tick();
  expect(f.ask).toHaveBeenCalledOnce();
});

it.each(['account', 'rules'] as const)(
  'checks %s again after an asynchronous context refresh before AI review',
  async (kind) => {
    const f = await fixture();
    f.advance();
    f.window.mockImplementation(async () => {
      if (f.window.mock.calls.length === 3) await f.change(kind);
      return structuredClone(f.current);
    });
    await f.store.tick();
    expect(f.ask).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
    expect(job(f.store)).toMatchObject({ paused: true, uncertain: false });
  },
);

it.each(['knowledge', 'history'] as const)(
  'withholds the review when the approved %s changes during composition',
  async (kind) => {
    const f = await fixture();
    f.current.hasPrior = true;
    f.current.history = [{ role: 'owner', text: 'Previous phrasing' }];
    f.advance();
    f.ask.mockImplementationOnce(async () => {
      if (kind === 'knowledge')
        f.context.mockResolvedValue({ lines: ['Keep it light.'], revision: 'edited' });
      else f.current.history = [{ role: 'owner', text: 'Edited wording' }];
      return composition;
    });
    await f.store.tick();
    expect(f.ask).toHaveBeenCalledOnce();
    expect(f.written).not.toHaveBeenCalled();
    expect(job(f.store).paused).toBe(true);
  },
);

function updateLedger(profile: string, sql: string) {
  const db = new DatabaseSync(join(profile, 'whatsapp-replies.db'));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

it('migrates legacy fixed-script permissions into a disabled schedule that cannot be resumed', async () => {
  const f = await fixture();
  updateLedger(
    f.profile,
    `
    INSERT INTO jobs(id,vault,contact,payload)
      SELECT id,vault,contact,json_remove(payload,'$.snapshot') FROM policies;
    DROP TABLE generated;
    DROP TABLE policies;
  `,
  );
  const restarted = await f.open();
  expect(job(restarted)).toMatchObject({ legacy: true, paused: true });
  f.advance();
  await restarted.tick();
  await expect(restarted.change(f.id, 'resume', true)).rejects.toThrow(/previous approval/i);
  expect(f.window).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
  const db = new DatabaseSync(join(f.profile, 'whatsapp-replies.db'), { readOnly: true });
  try {
    expect(db.prepare('SELECT count(*) AS n FROM jobs').get()?.n).toBe(0);
  } finally {
    db.close();
  }
  await restarted.change(f.id, 'remove');
  await restarted.enable(config);
  expect(job(restarted).paused).toBe(false);
});

it('refuses an edited audience before any contact discovery, AI call or transport write', async () => {
  const f = await fixture(broad('existing'));
  updateLedger(
    f.profile,
    "UPDATE policies SET payload=json_set(payload,'$.snapshot.audience.mode','everyone')",
  );
  f.advance();
  const restarted = await f.open();
  await expect(restarted.tick()).rejects.toThrow(/schedule/);
  expect(f.changes).not.toHaveBeenCalled();
  expect(f.window).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.written).not.toHaveBeenCalled();
});

it('stops a fresh burst containing a stale or pre-activation message', async () => {
  const f = await fixture();
  f.advance(30);
  f.current.burstStart = start + 1;
  await f.store.tick();
  f.advance();
  f.current.burstStart = start;
  await f.store.tick();
  expect(f.ask).not.toHaveBeenCalled();
});
it('stops when historical sync disqualifies a new chat during composition', async () => {
  const f = await fixture(broad('new'));
  f.changes.mockResolvedValue([contact(future, start + 1)]);
  f.current.firstAt = start + 1;
  f.advance();
  f.ask.mockImplementationOnce(async () => {
    f.current.firstAt = start - 1;
    return composition;
  });
  await f.store.tick();
  expect(f.ask).toHaveBeenCalledOnce();
  expect(f.send).not.toHaveBeenCalled();
});
it('holds a reflected auto-reply even after the cooldown', async () => {
  const f = await fixture();
  f.advance();
  await f.store.tick();
  f.advance(45, 'echo');
  if (f.current.incoming) f.current.incoming.text = composed;
  await f.store.tick();
  expect(f.written).toHaveBeenCalledOnce();
  expect(f.ask).toHaveBeenCalledTimes(2);
});
it('skips disclosure to the reviewer after expiry during composition', async () => {
  const f = await fixture();
  f.advance();
  f.ask.mockImplementationOnce(async () => {
    f.state.now += 21 * minute;
    return composition;
  });
  await f.store.tick();
  expect(f.ask).toHaveBeenCalledOnce();
  expect(f.send).not.toHaveBeenCalled();
});
