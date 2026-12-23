import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Vault } from '../vault.js';
import { type Ask, assistantPlan, selectReply, validateReplyPlan } from './assistant.js';
import { CollectionError, digest } from './model.js';
import { collectionRules, vaultKey } from './notes.js';
import { type Bridge, directRecipient, type replyWindow, type sendDirectReply } from './sources.js';

const configuration = z.object({
  agent: z.enum(['codex', 'claude']),
  plan: assistantPlan,
  scope: z.string().regex(directRecipient),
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
export type ReplyView = Omit<Job, 'account' | 'binding' | 'rulesKey' | 'since' | 'revision'>;
type Dependencies = {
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
function decode(row: Record<string, unknown>): Job {
  const job = jobSchema.parse(JSON.parse(z.string().parse(row.payload)));
  if (job.id !== row.id || contact(job) !== row.contact)
    throw new CollectionError('Check the reply schedule in this profile.');
  return job;
}
function save(db: DatabaseSync, job: Job) {
  db.prepare('UPDATE jobs SET payload=? WHERE id=?').run(JSON.stringify(job), job.id);
}
function allowed(db: DatabaseSync, job: Job, event: string, now: number) {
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
      if (create)
        db.exec(
          'CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,vault TEXT,contact TEXT UNIQUE,payload TEXT); CREATE TABLE IF NOT EXISTS attempts(event TEXT PRIMARY KEY,contact TEXT,at INTEGER); CREATE INDEX IF NOT EXISTS recent ON attempts(contact,at)',
        );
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
        db.prepare('SELECT * FROM jobs WHERE vault=?').all(this.key).map(decode),
      ) ?? []
    );
  }
  list(): ReplyView[] {
    return this.jobs().map(
      ({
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
      job.account === digest(job.scope.split('@')[0] ?? '') ||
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
    const previous = this.transaction(false, (db) =>
      db.prepare('SELECT * FROM jobs WHERE contact=? AND vault<>?').get(contact(config), this.key),
    );
    if (previous) {
      if (!retire || !(await retire()))
        throw new CollectionError(
          'This person already has a reply schedule in another vault. Nothing changed.',
        );
      await this.guard(config, await this.deps.connect(config.binding));
    }
    const now = this.deps.now();
    const job: Job = {
      ...config,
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
        const result = db
          .prepare('DELETE FROM jobs WHERE id=? AND payload=? AND contact=? AND vault<>?')
          .run(
            z.string().parse(previous.id),
            z.string().parse(previous.payload),
            contact(job),
            this.key,
          );
        if (result.changes !== 1)
          throw new CollectionError('The previous schedule changed. Review it again.');
      }
      if (db.prepare('SELECT 1 FROM jobs WHERE contact=?').get(contact(job)))
        throw new CollectionError(
          'This person already has a reply schedule. Remove it before creating another.',
        );
      db.prepare('INSERT INTO jobs VALUES(?,?,?,?)').run(
        job.id,
        this.key,
        contact(job),
        JSON.stringify(job),
      );
    });
  }
  private update<T>(id: string, fn: (db: DatabaseSync, job: Job) => T) {
    return this.transaction(false, (db) => {
      const row = db.prepare('SELECT * FROM jobs WHERE vault=? AND id=?').get(this.key, id);
      if (!row) return;
      const j = decode(row);
      const result = fn(db, j);
      save(db, j);
      return result;
    });
  }
  async change(id: string, action: 'resume' | 'pause' | 'remove', checked = false) {
    if (action === 'resume') {
      const job = this.jobs().find((j) => j.id === id);
      if (!job?.paused) return;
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
        if (action === 'remove') db.prepare('DELETE FROM jobs WHERE id=?').run(id);
        else Object.assign(j, { revision: randomUUID(), paused: true, status: 'Paused' });
      });
  }
  async tick() {
    for (const item of this.jobs()) {
      const now = this.deps.now();
      if (!this.deps.current() || item.paused || item.next > now) continue;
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
      if (claim) await this.process(claim.job, claim.since);
    }
  }
  private async process(job: Job, since: number) {
    const finish = (status: string, held = false, error = '') =>
      this.update(job.id, (_, j) => {
        if (j.revision !== job.revision || j.uncertain) return;
        j.status = status;
        j.error = error;
        j.paused = !!error;
        if (held) j.held++;
      });
    const active = () =>
      this.deps.current() && this.jobs().some((j) => j.revision === job.revision && !j.paused);
    try {
      const b = await this.deps.connect(job.binding);
      await this.guard(job, b);
      if (!active()) return;
      const snapshot = await this.deps.window(b, job.scope, since);
      const incoming = snapshot.incoming;
      if (!incoming || snapshot.blocked || incoming.at <= since) {
        const held = snapshot.blocked && snapshot.reason !== 'outgoing';
        return finish(held ? 'Left an unclear message for you' : idle, held);
      }
      const event = digest(JSON.stringify([contact(job), incoming.id]));
      const timely = (now: number) =>
        incoming.at <= job.last &&
        incoming.at <= now &&
        now - incoming.at <= fresh &&
        (!snapshot.lastOwn || snapshot.lastOwn <= incoming.at - cooldown);
      if (
        !timely(this.deps.now()) ||
        !this.transaction(false, (db) => allowed(db, job, event, this.deps.now()))
      )
        return finish('Skipped an older or repeated message', true);
      if (!active()) return;
      const reply = await selectReply(
        async (agent, prompt) => {
          await this.guard(job, b);
          if (!active()) throw new CollectionError(changed);
          return this.deps.ask(agent, prompt);
        },
        job.agent,
        job.plan,
        incoming.text,
      );
      if (!reply) return finish('Left a message for you. Check WhatsApp.', true);
      if (!active()) return;
      let reserved = false;
      await this.deps.send(b, job.scope, reply, async () => {
        await this.guard(job, b);
        const latest = await this.deps.window(b, job.scope, since);
        if (
          latest.blocked ||
          latest.lastOwn !== snapshot.lastOwn ||
          latest.incoming?.id !== incoming.id ||
          latest.incoming.at !== incoming.at ||
          latest.incoming.text !== incoming.text
        )
          throw new CollectionError(changed);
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
            !allowed(db, j, event, now)
          )
            return false;
          db.prepare('INSERT INTO attempts VALUES(?,?,?)').run(event, contact(j), now);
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
