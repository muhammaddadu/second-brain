import { randomUUID } from 'node:crypto';
import { mkdir, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { readClientConfig, writeClientConfig } from '../client-config.js';
import { noteExtensionOf } from '../paths.js';
import type { Vault } from '../vault.js';
import {
  CollectionError,
  type CollectionSpec,
  collectionSpec,
  digest,
  type Entry,
  identity,
  keyFor,
  selectEntries,
} from './model.js';
import {
  applyNotes,
  collectionRules,
  type Patch,
  personContext,
  planNotes,
  vaultKey,
} from './notes.js';

const jobSchema = z.object({
  id: z.uuid(),
  spec: collectionSpec,
  account: z.string(),
  binding: z.string(),
  rulesKey: z.string(),
  paused: z.boolean(),
  last: z.number(),
  next: z.number(),
  hostRun: z.number(),
  error: z.string(),
  count: z.number(),
  since: z.number(),
  seen: z.array(z.string()),
  styles: z.record(
    z.string(),
    z.object({ total: z.number(), questions: z.number(), short: z.number() }),
  ),
  paths: z.array(z.string()),
});
const state = z.object({ version: z.literal(1), jobs: z.array(jobSchema) });
export type CollectionJob = z.infer<typeof jobSchema>;
export type RunKind = 'manual' | 'desktop' | 'external';
type Batch = { account: string; entries: Entry[] };
export interface Dependencies {
  read: (spec: CollectionSpec, binding: string, since: number, account: string) => Promise<Batch>;
  analyse: (spec: CollectionSpec, entries: Entry[]) => Promise<string[]>;
  current: () => boolean;
  now: () => number;
}
export type Plan = { job: CollectionJob; patches: Patch[]; base: string; expires: number };
const DAY = 86400000;
const requestName = (profile: string, id: string) =>
  join(profile, `collection-${z.uuid().parse(id)}.request`);
export async function queueCollection(profile: string | undefined, id: string) {
  if (!profile || !isAbsolute(profile))
    throw new CollectionError('Run the desktop-installed brain CLI.');
  const path = requestName(profile, id);
  const previous = await readClientConfig(path);
  await writeClientConfig(path, previous, String(Date.now()));
  return 'Request queued. Keep Second Brain open on the vault with this task enabled. Check Living Collections to see when it runs.';
}

export function due(job: CollectionJob, kind: RunKind, now: number) {
  return !job.paused && (kind === 'manual' || (job.spec.host === kind && job.next <= now));
}
export function handoff(job: CollectionJob) {
  const { agent, minutes, depth } = job.spec;
  const tool = agent === 'codex' ? 'Codex' : 'Claude Code';
  return [
    `Set up a local task in ${tool} every ${minutes} minutes using the default model. Replace any previous task for this collection. If you can’t schedule it locally, stop and tell me. Don’t create a cloud task.`,
    'Run only this command on my computer.',
    `brain collections run --id ${job.id}`,
    `Don’t read files or messages or use other tools. Report whether the request was queued. Second Brain handles the ${depth} analysis through the signed-in ${tool} CLI and records completion while this vault is open.`,
  ].join('\n');
}
export function publicJob(job: CollectionJob) {
  const { id, spec, paused, last, next, count, error, paths, hostRun } = job;
  return {
    id,
    spec,
    paused,
    last,
    next,
    count,
    error,
    paths,
    hostRun,
    total: job.seen.length,
    handoff: spec.host === 'external' ? handoff(job) : '',
  };
}

const describe = (error: unknown) =>
  error instanceof CollectionError
    ? error.message
    : 'Run interrupted. Check source access and note format, then retry. Your checkpoint was kept.';
function individuals(spec: CollectionSpec): CollectionSpec[] {
  const { additional, ...base } = spec;
  return [base, ...(additional ?? []).map((contact) => ({ ...base, ...contact }))];
}
function combine(staged: Patch[], changes: Patch[]) {
  for (const change of changes) {
    const prior = staged.find((p) => p.path === change.path);
    if (prior) {
      prior.after = change.after;
      prior.lines.push(...change.lines);
      prior.references.push(...change.references);
    } else staged.push(change);
  }
}
export class CollectionStore {
  private file: string;
  private constructor(
    private profile: string,
    private vault: Vault,
    private key: string,
    private deps: Dependencies,
  ) {
    this.file = join(profile, `collections-${key}.json`);
  }
  static async open(profile: string, vault: Vault, deps: Dependencies) {
    return new CollectionStore(profile, vault, await vaultKey(vault), deps);
  }
  private async load() {
    const raw = await readClientConfig(this.file);
    if (raw === null) return { raw, jobs: [] as CollectionJob[] };
    try {
      return { raw, jobs: state.parse(JSON.parse(raw)).jobs };
    } catch {
      throw new CollectionError(
        'The schedule file needs repair. Restore it from a backup. No jobs will run.',
      );
    }
  }
  /** Reuse owner-selected folders only for the active vault. Never expose paths over IPC. */
  async context(account: string, scope: string) {
    const matches = (await this.load()).jobs
      .filter(
        (j) => j.account === account && j.spec.source === 'whatsapp' && j.spec.kind !== 'projects',
      )
      .flatMap((j) => individuals(j.spec))
      .filter((s) => s.scope === scope);
    const spec = matches[0];
    if (!spec || matches.some((m) => m.person !== spec.person)) return [];
    return personContext(this.vault, spec.person, identity(spec, account));
  }
  async savedBridges() {
    return [
      ...new Set(
        (await this.load()).jobs.filter((j) => j.spec.source === 'whatsapp').map((j) => j.binding),
      ),
    ];
  }
  async list() {
    return (await this.load()).jobs.map(publicJob);
  }
  private async exclusive<T>(callback: (jobs: CollectionJob[], raw: string | null) => Promise<T>) {
    await mkdir(this.profile, { recursive: true, mode: 0o700 });
    const { DatabaseSync }: typeof import('node:sqlite') = createRequire(import.meta.url)(
      'node:sqlite',
    );
    const db = new DatabaseSync(join(this.profile, 'collection-lock.db'));
    try {
      try {
        db.exec('BEGIN IMMEDIATE');
      } catch {
        throw new CollectionError('Another collection is running. Try again shortly.');
      }
      const { raw, jobs } = await this.load();
      return await callback(jobs, raw);
    } finally {
      db.close();
    }
  }
  private async save(jobs: CollectionJob[], raw: string | null) {
    await writeClientConfig(this.file, raw, JSON.stringify({ version: 1, jobs }));
  }
  private async guard(key: string) {
    if (!this.deps.current() || this.key !== (await vaultKey(this.vault)))
      throw new CollectionError('The active vault changed. Open the original vault to continue.');
    if (digest(await collectionRules(this.vault)) !== key)
      throw new CollectionError('Vault rules changed. Review the new rules and preview again.');
  }
  private async prepare(job: CollectionJob, installing = false) {
    const now = this.deps.now();
    let account = job.account;
    const known = job.paths.map((p) => p.slice(0, -(noteExtensionOf(p)?.length ?? 0)));
    const seen = [...job.seen],
      paths = new Set<string>(),
      patches: Patch[] = [];
    const styles = { ...job.styles };
    let cursor = now,
      count = 0;
    const members = individuals(job.spec);
    for (const spec of members) {
      await this.guard(job.rulesKey);
      const batch = await this.deps.read(spec, job.binding, job.since, account);
      if (!batch.account || (account && account !== batch.account))
        throw new CollectionError(
          'The connected account has changed. Reconnect the original account.',
        );
      account = batch.account;
      await this.guard(job.rulesKey);
      const person = identity(spec, account);
      const fresh = selectEntries(spec, batch.entries, person, seen, job.since, now);
      if (installing && !fresh.length)
        throw new CollectionError(
          'No matching messages for ' +
            spec.person +
            '. Check the sender and date range before installing.',
        );
      const plan = (items: Entry[], summaries: string[]) =>
        planNotes(
          this.vault,
          spec,
          person,
          items,
          summaries,
          known,
          patches,
          styles[person],
          members.some((m) => m.scope !== spec.scope && m.person === spec.person),
        );
      let draft = await plan(fresh, []);
      const needed = fresh.filter((e) =>
        draft.patches.some((p) => p.references.includes(`LC-${keyFor(e, person)}`)),
      );
      if (needed.length && spec.agent !== 'local') {
        await this.guard(job.rulesKey);
        const summaries = await this.deps.analyse(spec, needed);
        if (summaries.length !== needed.length)
          throw new CollectionError('Incomplete analysis. Run again.');
        draft = await plan(needed, summaries);
      }
      if (draft.style) styles[person] = draft.style;
      combine(patches, draft.patches);
      for (const path of draft.paths) paths.add(path);
      seen.push(...fresh.map((e) => keyFor(e, person)));
      count += needed.length;
      if (fresh.length === 25) cursor = Math.min(cursor, Date.parse(fresh.at(-1)?.at ?? ''));
    }
    return {
      patches,
      job: {
        ...job,
        paths: [...paths],
        account,
        last: now,
        next: now + job.spec.minutes * 60000,
        error: '',
        count,
        seen,
        styles,
        since: Math.max(job.since, cursor - 2 * DAY),
      },
    };
  }
  async preview(
    input: CollectionSpec,
    rulesKey: string,
    binding: string,
    id?: string,
    expectedAccount = '',
  ) {
    const parsed = collectionSpec.safeParse(input);
    if (!parsed.success)
      throw new CollectionError(
        'Check the sender, names and schedule. Use letters, numbers and spaces for names.',
      );
    const spec = parsed.data;
    if (
      spec.source === 'sample' &&
      (spec.agent !== 'local' || spec.host !== 'manual' || spec.scope !== 'trail')
    )
      throw new CollectionError('The sample only runs locally on demand.');
    return this.exclusive(async (jobs, raw) => {
      const prior = jobs.find((j) => j.id === id);
      if (id && !prior) throw new CollectionError('Collection no longer installed.');
      if (
        prior &&
        (JSON.stringify(prior.spec.additional ?? []) !== JSON.stringify(spec.additional ?? []) ||
          (['source', 'person', 'project', 'kind', 'scope'] as const).some(
            (k) => prior.spec[k] !== spec[k],
          ))
      )
        throw new CollectionError(
          'Install a separate collection to change the senders or destination.',
        );
      const now = this.deps.now();
      const job: CollectionJob = {
        ...(prior ?? {
          id: randomUUID(),
          last: 0,
          next: 0,
          seen: [],
          count: 0,
          account: expectedAccount,
          styles: {},
          paths: [],
          since: now - spec.days * DAY,
          error: '',
        }),
        spec,
        rulesKey,
        binding: binding || prior?.binding || '',
        hostRun: 0,
        paused: false,
      };
      const prepared = await this.prepare(job, !prior);
      const selected = new Set(individuals(spec).map((s) => identity(s, prepared.job.account)));
      if (
        jobs.some(
          (j) =>
            j.id !== id &&
            individuals(j.spec).some((s) => selected.has(identity(s, j.account))) &&
            j.spec.kind === spec.kind &&
            j.spec.project === spec.project,
        )
      )
        throw new CollectionError(
          'A collection for this sender is already installed. Edit it in the library.',
        );
      return { ...prepared, base: digest(raw ?? ''), expires: this.deps.now() + 600000 };
    });
  }
  async approve(plan: Plan) {
    return this.exclusive(async (jobs, raw) => {
      if (plan.expires < this.deps.now() || plan.base !== digest(raw ?? ''))
        throw new CollectionError('The preview expired or another run finished. Preview again.');
      const { job, patches } = plan;
      await this.guard(job.rulesKey);
      await applyNotes(this.vault, patches, () => this.guard(job.rulesKey));
      await this.save([job, ...jobs.filter((j) => j.id !== job.id)], raw);
    });
  }
  async change(id: string, action: 'remove' | 'pause' | 'resume') {
    return this.exclusive(async (jobs, raw) => {
      const j = jobs.find((j) => j.id === id);
      if (!j) throw new CollectionError('Collection not found.');
      j.paused = action !== 'resume';
      if (action === 'resume') {
        await this.guard(j.rulesKey);
        j.next = this.deps.now();
        j.error = '';
      }
      await unlink(requestName(this.profile, j.id)).catch(() => {});
      await this.save(action === 'remove' ? jobs.filter((x) => x.id !== id) : jobs, raw);
    });
  }
  async run(id: string, kind: RunKind) {
    return this.exclusive(async (jobs, raw) => {
      const j = jobs.find((job) => job.id === id);
      const now = this.deps.now();
      if (!j || !due(j, kind, now)) return;
      try {
        const { job, patches } = await this.prepare(j);
        await this.guard(job.rulesKey);
        await applyNotes(this.vault, patches, () => this.guard(job.rulesKey));
        Object.assign(j, job);
        if (kind === 'external') j.hostRun = now;
      } catch (e) {
        j.error = describe(e);
        j.next = now + j.spec.minutes * 60000;
        if (e instanceof CollectionError && e.message.includes('Vault rules changed'))
          j.paused = true;
      }
      await this.save(jobs, raw);
    });
  }
  async tick() {
    const now = this.deps.now();
    for (const job of (await this.load()).jobs) {
      if (!this.deps.current()) return;
      if (due(job, 'desktop', now)) await this.run(job.id, 'desktop');
      if (job.spec.host !== 'external') continue;
      const path = requestName(this.profile, job.id);
      const raw = await readClientConfig(path);
      if (raw === null) continue;
      const age = now - Number(raw);
      if (age >= 0 && age < job.spec.minutes * 60000 && !job.paused) {
        if (!due(job, 'external', now)) continue;
        await this.run(job.id, 'external');
      }
      if ((await readClientConfig(path)) === raw) await unlink(path).catch(() => {});
    }
  }
}
