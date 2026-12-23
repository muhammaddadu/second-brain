import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openVault } from '../vault.js';
import type { Ask } from './assistant.js';
import { digest } from './model.js';
import { ReplyStore } from './replies.js';
import type { ReplyWindow, replyWindow, sendDirectReply } from './sources.js';

const minute = 60_000;
const start = Date.parse('2026-08-11T08:00:00Z');
const config: Parameters<ReplyStore['enable']>[0] = {
  agent: 'codex',
  scope: '101@s.whatsapp.net',
  person: 'Rowan',
  account: 'synthetic account',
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
const classification = JSON.stringify({
  intent: 'thanks',
  allowed: true,
  clear: true,
  sensitive: false,
});
const review = JSON.stringify({ intent: 'thanks', safe: true, conflict: false, ambiguous: false });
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
async function fixture() {
  const profile = join(root, 'profile');
  const vault = join(root, 'one');
  const bridge = { directory: join(root, 'synthetic'), port: 8080 };
  const state = { now: start, active: true, account: config.account };
  const connect = vi.fn(async (_binding: string) => bridge);
  const ask = vi.fn<Ask>(async (_agent, prompt) =>
    prompt.includes('"conflict"') ? review : classification,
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
  const deps = {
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
  await store.enable(config);
  const { id } = job(store);
  return {
    store,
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
  expect(f.window).toHaveBeenCalledTimes(2);
  expect(f.window).toHaveBeenLastCalledWith(expect.anything(), config.scope, start);
  expect(f.ask).toHaveBeenCalledTimes(2);
  expect(f.written.mock.calls).toEqual([[config.scope, 'My pleasure!']]);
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
  expect(f.window).toHaveBeenLastCalledWith(expect.anything(), config.scope, resumed);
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
  await expect(other.enable(config, async () => false)).rejects.toThrow(/another vault/);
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
      return classification;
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
  f.window.mockResolvedValueOnce(structuredClone(f.current)).mockImplementationOnce(async () => {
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
  f.confirmAccount.mockResolvedValueOnce('account changed in transit');
  f.advance();
  await f.store.tick();
  expect(f.confirmAccount).toHaveBeenCalledOnce();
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
