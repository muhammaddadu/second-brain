import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Vault } from '../vault.js';
import { type Ask, assistantPlan, selectReply, validateReplyPlan } from './assistant.js';
import {
  excludeNumber,
  matchesAudience,
  overlaps,
  type Snapshot,
  snapshotSchema,
  validNumber,
} from './audience.js';
import { integrity } from './integrity.js';
import { type Audience, CollectionError, digest, directRecipient } from './model.js';
import { collectionRules, vaultKey } from './notes.js';
import type { Bridge, Contact, replyWindow, sendDirectReply } from './sources.js';

const configuration = z.object({
  snapshot: snapshotSchema.optional(),
  agent: z.enum(['codex', 'claude']),
  plan: assistantPlan,
  scope: z.union([z.literal('all'), z.string().regex(directRecipient)]),
  person: z.string().min(1),
  account: z.string().min(1),
  binding: z.string().min(1),
  rulesKey: z.string(),
});
const jobSchema = configuration.extend({
  id: z.uuid(),
  revision: z.uuid(),
  paused: z.boolean(),
  uncertain: z.boolean(),
  last: z.number(),
  next: z.number(),
  since: z.number(),
  sent: z.number(),
  held: z.number(),
  status: z.string(),
  error: z.string(),
});
type Job = z.infer<typeof jobSchema>;
export type ReplyView = Omit<
  Job,
  'account' | 'binding' | 'rulesKey' | 'since' | 'revision' | 'snapshot'
> & { legacy?: boolean; accountLabel?: string; audience?: Audience };
type Dependencies = {
  changes?: (bridge: Bridge, account: string, since: number) => Promise<Contact[]>;
  context?: (
    account: string,
    scope: string,
    incoming: string,
  ) => Promise<{ lines: string[]; revision: string }>;
  current: () => boolean;
  now: () => number;
  connect: (binding: string) => Promise<Bridge>;
  account: (bridge: Bridge) => Promise<string>;
  confirmAccount?: (bridge: Bridge) => Promise<string>;
  window: typeof replyWindow;
  send: typeof sendDirectReply;
  ask: Ask;
};
const minute = 60000;
const day = 1440 * minute;
const fresh = 20 * minute;
const cooldown = 30 * minute;
const limit = 6;
const contact = (job: Pick<Job, 'account' | 'scope'>) =>
  digest(JSON.stringify([job.account, job.scope]));
const changed = 'The account or vault changed. Check the connection and review your rules again.';
const uncertain =
  'Delivery uncertain. Check WhatsApp before resuming. This message won’t be tried again.';
const paused = 'Replies paused. Check WhatsApp and your AI sign-in, then resume.';
const idle = 'Waiting for new messages';
function selected(scope: string): Snapshot {
  return {
    audience: { mode: 'selected', include: [scope], exclude: [] },
    baseline: [scope],
    enrolled: 0,
    accountLabel: 'WhatsApp',
  };
}
function reservation(job: Job) {
  return job.scope === 'all' ? job.id : contact(job);
}
function decode(profile: string, row: Record<string, unknown>): Job {
  const payload = z.string().parse(row.payload);
  if (integrity(profile, JSON.stringify([row.vault, payload])) !== row.seal)
    throw new CollectionError('Restore the original reply schedule. Sending is disabled.');
  const job = jobSchema.parse(JSON.parse(payload));
  if (job.id !== row.id || reservation(job) !== row.contact)
    throw new CollectionError('Check the reply schedule in this profile.');
  return job;
}
function save(db: DatabaseSync, job: Job, profile: string, vault: string, insert = false) {
  const payload = JSON.stringify(job);
  const seal = integrity(profile, JSON.stringify([vault, payload]), insert);
  if (insert)
    db.prepare('INSERT INTO policies VALUES(?,?,?,?,?)').run(
      job.id,
      vault,
      reservation(job),
      payload,
      seal,
    );
  else db.prepare('UPDATE policies SET payload=?,seal=? WHERE id=?').run(payload, seal, job.id);
}
function allowed(
  db: DatabaseSync,
  job: Pick<Job, 'account' | 'scope'>,
  event: string,
  now: number,
) {
  const result = db
    .prepare('SELECT count(*) AS total,max(at) AS recent FROM attempts WHERE contact=? AND at>?')
    .get(contact(job), now - day);
  return (
    result &&
    Number(result.total) < limit &&
    (result.recent === null || Number(result.recent) <= now - cooldown) &&
    !db.prepare('SELECT 1 FROM attempts WHERE event=?').get(event)
  );
}

/** Private profile ledger. No inbound text or raw People note is stored. */
export class ReplyStore {
  private file: string;
  private constructor(
    private profile: string,
    private vault: Vault,
    private key: string,
    private deps: Dependencies,
  ) {
    this.file = join(profile, 'whatsapp-replies.db');
  }
  static async open(profile: string, vault: Vault, deps: Dependencies) {
    return new ReplyStore(profile, vault, await vaultKey(vault), deps);
  }
  private transaction<T>(create: boolean, fn: (db: DatabaseSync) => T): T | undefined {
    if (create) {
      mkdirSync(this.profile, { recursive: true, mode: 0o700 });
      try {
        closeSync(openSync(this.file, 'wx', 0o600));
      } catch (e) {
        if (!(e instanceof Error && 'code' in e && e.code === 'EEXIST')) throw e;
      }
    }
    const stat = lstatSync(this.file, { throwIfNoEntry: false });
    if (!stat) return;
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077))
    )
      throw new CollectionError('Use a private desktop profile for replies.');
    const { DatabaseSync }: typeof import('node:sqlite') = createRequire(import.meta.url)(
      'node:sqlite',
    );
    const db = new DatabaseSync(this.file, { allowExtension: false });
    try {
      db.exec(
        'PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE',
      );
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='policies'").get()) {
        db.exec(
          'CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,vault TEXT,contact TEXT UNIQUE,payload TEXT); CREATE TABLE IF NOT EXISTS attempts(event TEXT PRIMARY KEY,contact TEXT,at INTEGER); CREATE INDEX IF NOT EXISTS recent ON attempts(contact,at); CREATE TABLE policies(id TEXT PRIMARY KEY,vault TEXT,contact TEXT UNIQUE,payload TEXT,seal TEXT); CREATE TABLE generated(event TEXT PRIMARY KEY,hash TEXT)',
        );
        // Move old approvals out of the old runner's reach, including on downgrade.
        for (const row of db.prepare('SELECT * FROM jobs').all()) {
          const job = jobSchema.parse({
            ...JSON.parse(z.string().parse(row.payload)),
            snapshot: undefined,
            paused: true,
            error: 'Review the new permissions. Remove this schedule and set up replies again.',
            status: 'Previous approval paused',
          });
          save(db, job, this.profile, z.string().parse(row.vault), true);
        }
        db.exec('DELETE FROM jobs');
      }
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } finally {
      db.close();
    }
  }
  private jobs() {
    return (
      this.transaction(false, (db) =>
        db
          .prepare('SELECT * FROM policies WHERE vault=?')
          .all(this.key)
          .map((row) => decode(this.profile, row)),
      ) ?? []
    );
  }
  list(): ReplyView[] {
    return this.jobs().map(
      ({
        snapshot,
        id,
        agent,
        plan,
        scope,
        person,
        paused,
        uncertain,
        last,
        next,
        sent,
        held,
        status,
        error,
      }) => ({
        ...(snapshot
          ? { audience: snapshot.audience, accountLabel: snapshot.accountLabel }
          : { legacy: true }),
        id,
        agent,
        plan,
        scope,
        person,
        paused,
        uncertain,
        last,
        next,
        sent,
        held,
        status,
        error,
      }),
    );
  }
  savedBridges() {
    return this.jobs().map((j) => j.binding);
  }
  private async guard(job: z.infer<typeof configuration>, bridge: Bridge, final = false) {
    if (
      !this.deps.current() ||
      (job.scope !== 'all' && !validNumber(job.account, job.scope)) ||
      job.account !==
        (await (final && this.deps.confirmAccount
          ? this.deps.confirmAccount(bridge)
          : this.deps.account(bridge))) ||
      this.key !== (await vaultKey(this.vault)) ||
      digest(await collectionRules(this.vault)) !== job.rulesKey ||
      !this.deps.current()
    )
      throw new CollectionError(changed);
  }
  async enable(input: z.infer<typeof configuration>, retire?: () => Promise<boolean>) {
    const config = configuration.parse(input);
    validateReplyPlan(config.plan);
    await this.guard(config, await this.deps.connect(config.binding));
    if (config.scope === 'all' && !config.snapshot)
      throw new CollectionError('Review the contact selection first.');
    const snapshot = config.snapshot ?? selected(config.scope);
    const single = snapshot.audience.mode === 'selected' && snapshot.audience.include.length === 1;
    if (
      (single ? config.scope !== snapshot.audience.include[0] : config.scope !== 'all') ||
      snapshot.audience.include.some((id) => !validNumber(config.account, id)) ||
      (!single && (config.plan.people.length > 0 || config.plan.project))
    )
      throw new CollectionError(
        'Use a general style without names for multiple people. Check your selection.',
      );
    const conflicts = (db: DatabaseSync) =>
      db
        .prepare('SELECT * FROM policies')
        .all()
        .filter((row) => {
          const other = decode(this.profile, row);
          return (
            other.account === config.account &&
            overlaps(snapshot, other.snapshot ?? selected(other.scope), other.account)
          );
        });
    const prior = this.transaction(false, conflicts) ?? [];
    if (prior.length > 1 || prior.some((row) => row.vault === this.key))
      throw new CollectionError(
        'Another reply schedule covers these people. Remove it or add exclusions first.',
      );
    const previous = prior[0];
    if (previous) {
      if (!retire || !(await retire()))
        throw new CollectionError('Another vault already covers these people. Nothing changed.');
      await this.guard(config, await this.deps.connect(config.binding));
    }
    const now = this.deps.now();
    const job: Job = {
      ...config,
      snapshot: { ...snapshot, enrolled: now },
      id: randomUUID(),
      revision: randomUUID(),
      since: now,
      next: now + config.plan.minutes * minute,
      last: 0,
      sent: 0,
      held: 0,
      paused: false,
      uncertain: false,
      status: idle,
      error: '',
    };
    this.transaction(true, (db) => {
      if (previous) {
        const removed = db
          .prepare('DELETE FROM policies WHERE id=? AND seal=? AND vault<>?')
          .run(z.string().parse(previous.id), z.string().parse(previous.seal), this.key);
        if (removed.changes !== 1)
          throw new CollectionError('The previous schedule changed. Review it again.');
      }
      if (conflicts(db).length)
        throw new CollectionError('An existing schedule covers these people.');
      save(db, job, this.profile, this.key, true);
    });
  }
  private update<T>(id: string, fn: (db: DatabaseSync, job: Job) => T) {
    return this.transaction(false, (db) => {
      const row = db.prepare('SELECT * FROM policies WHERE vault=? AND id=?').get(this.key, id);
      if (!row) return;
      const j = decode(this.profile, row);
      const result = fn(db, j);
      save(db, j, this.profile, this.key);
      return result;
    });
  }
  exclude(id: string, scope: string) {
    this.update(id, (_, job) => {
      if (!job.snapshot) throw new CollectionError('Set up replies again.');
      job.snapshot.audience = excludeNumber(job.snapshot.audience, scope);
      job.revision = randomUUID();
    });
  }
  async change(id: string, action: 'resume' | 'pause' | 'remove', checked = false) {
    if (action === 'resume') {
      const job = this.jobs().find((j) => j.id === id);
      if (!job?.paused) return;
      if (!job.snapshot)
        throw new CollectionError('Previous approval expired. Set up replies again.');
      if (job.uncertain && checked !== true) throw new CollectionError(uncertain);
      await this.guard(job, await this.deps.connect(job.binding));
      this.update(id, (_, j) => {
        if (j.revision !== job.revision) return;
        const now = this.deps.now();
        Object.assign(j, {
          revision: randomUUID(),
          paused: false,
          uncertain: false,
          error: '',
          status: idle,
          since: now,
          next: now + j.plan.minutes * minute,
        });
      });
    } else
      this.update(id, (db, j) => {
        if (action === 'remove') db.prepare('DELETE FROM policies WHERE id=?').run(id);
        else Object.assign(j, { revision: randomUUID(), paused: true, status: 'Paused' });
      });
  }
  async tick() {
    for (const item of this.jobs()) {
      const now = this.deps.now();
      if (!item.snapshot || !this.deps.current() || item.paused || item.next > now) continue;
      // Advance before any network/AI call. No backlog replay on failure or crash.
      const claim = this.update(item.id, (_, j) => {
        if (j.paused || j.next > now || j.revision !== item.revision) return;
        const since = j.since;
        Object.assign(j, {
          since: now,
          last: now,
          next: now + j.plan.minutes * minute,
          revision: randomUUID(),
          status: 'Checking WhatsApp',
        });
        return { job: j, since };
      });
      if (!claim?.job.snapshot) continue;
      const { job, since } = claim;
      try {
        const b = await this.deps.connect(job.binding);
        await this.guard(job, b);
        const eligible = matchesAudience(claim.job.snapshot, job.account);
        const candidates: Contact[] =
          job.scope === 'all'
            ? ((await this.deps.changes?.(b, job.account, since)) ?? [])
            : [{ scope: job.scope, person: job.person }];
        let checked = false;
        for (const { scope, firstAt } of candidates) {
          if (!eligible(scope, firstAt) || (claim.job.snapshot.audience.mode === 'new' && !firstAt))
            continue;
          if (!this.active(job)) break;
          checked = true;
          await this.process(job, since, b, scope);
        }
        if (!checked)
          this.update(job.id, (_, j) => {
            if (j.revision === job.revision) j.status = idle;
          });
      } catch {
        this.update(job.id, (_, j) => {
          if (j.revision === job.revision && !j.uncertain)
            Object.assign(j, { paused: true, status: 'Stopped', error: paused });
        });
      }
    }
  }
  private active(job: Job) {
    return this.deps.current() && this.jobs().some((j) => j.revision === job.revision && !j.paused);
  }
  private async process(job: Job, since: number, b: Bridge, scope: string) {
    const target = { account: job.account, scope };
    const finish = (status: string, held = false, error = '') =>
      this.update(job.id, (_, j) => {
        if (j.revision !== job.revision || j.uncertain) return;
        j.status = status;
        j.error = error;
        j.paused = !!error;
        if (held) j.held++;
      });
    const active = () => this.active(job);
    try {
      await this.guard(job, b);
      if (!active()) return;
      const records =
        this.transaction(false, (db) =>
          db
            .prepare(
              'SELECT at,hash FROM attempts LEFT JOIN generated USING(event) WHERE contact=?',
            )
            .all(contact(target)),
        ) ?? [];
      const hashes = new Set(records.map((r) => r.hash));
      const generated = (text: string, at: number) =>
        hashes.has(digest(text.trim())) ||
        (hashes.has(null) &&
          records.some((r) => r.hash === null && Math.abs(at - Number(r.at)) < 5 * minute));
      const read = () => this.deps.window(b, scope, since, generated, job.account);
      const snapshot = await read();
      const incoming = snapshot.incoming;
      if (!incoming || snapshot.blocked || incoming.at <= since) {
        const held = snapshot.blocked && snapshot.reason !== 'outgoing';
        return finish(held ? 'Left an unclear message for you' : idle, held);
      }
      if (
        job.snapshot?.audience.mode === 'new' &&
        (!snapshot.firstAt || snapshot.firstAt <= job.snapshot.enrolled)
      )
        return finish('Could not verify a new chat', true);
      const first = snapshot.burstStart ?? incoming.at;
      const event = digest(JSON.stringify([contact(target), incoming.id]));
      const timely = (now: number) =>
        incoming.at <= job.last &&
        incoming.at <= now &&
        first > since &&
        first <= incoming.at &&
        now - first <= fresh &&
        (!snapshot.lastOwn || snapshot.lastOwn <= first - cooldown);
      if (
        incoming.text.split(/\r?\n/).some((line) => hashes.has(digest(line.trim()))) ||
        !timely(this.deps.now()) ||
        !this.transaction(false, (db) => allowed(db, target, event, this.deps.now()))
      )
        return finish('Skipped an older or repeated message', true);
      if (!active()) return;
      const newPerson = !snapshot.hasPrior;
      const knowledge = async () =>
        newPerson || !this.deps.context
          ? { lines: [], revision: '' }
          : this.deps.context(job.account, scope, incoming.text);
      const note = await knowledge();
      const unchanged = async () => {
        if (
          !active() ||
          JSON.stringify(note) !== JSON.stringify(await knowledge()) ||
          JSON.stringify(snapshot) !== JSON.stringify(await read())
        )
          throw new CollectionError(changed);
      };
      const reply = await selectReply(
        async (agent, prompt) => {
          await this.guard(job, b);
          await unchanged();
          await this.guard(job, b, true);
          if (!active()) throw new CollectionError(changed);
          if (!timely(this.deps.now())) return '{"hold":true}';
          return this.deps.ask(agent, prompt);
        },
        job.agent,
        job.plan,
        incoming.text,
        { history: newPerson ? [] : (snapshot.history ?? []), knowledge: note.lines, newPerson },
      );
      if (!reply) return finish('Left a message for you. Check WhatsApp.', true);
      if (!active()) return;
      let reserved = false;
      await this.deps.send(b, scope, reply, async () => {
        await this.guard(job, b);
        await unchanged();
        await this.guard(job, b, true);
        // Commit before the transport writes. A crash or lost acknowledgement
        // leaves this contact stopped and this exact event permanently spent.
        const locked = this.update(job.id, (db, j) => {
          const now = this.deps.now();
          if (
            !this.deps.current() ||
            j.revision !== job.revision ||
            j.paused ||
            !timely(now) ||
            !allowed(db, target, event, now)
          )
            return false;
          db.prepare('INSERT INTO attempts VALUES(?,?,?)').run(event, contact(target), now);
          db.prepare('INSERT INTO generated VALUES(?,?)').run(event, digest(reply.trim()));
          Object.assign(j, {
            paused: true,
            uncertain: true,
            error: uncertain,
            status: 'Checking delivery',
          });
          return true;
        });
        if (!locked) throw new CollectionError(changed);
        reserved = true;
      });
      if (!reserved) throw new CollectionError(changed);
      this.update(job.id, (_, j) => {
        if (j.revision !== job.revision || !j.uncertain) return;
        Object.assign(j, {
          paused: false,
          uncertain: false,
          error: '',
          sent: j.sent + 1,
          status: 'Reply sent',
        });
      });
    } catch (e) {
      finish(
        'Stopped',
        false,
        e instanceof CollectionError && e.message === changed ? changed : paused,
      );
    }
  }
}
