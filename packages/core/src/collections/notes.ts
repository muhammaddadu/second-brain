import { lstat, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile } from '../atomic.js';
import { blocksToText } from '../blocks-text.js';
import { parseNote, serializeNote } from '../envelope.js';
import { frontmatterSource } from '../frontmatter.js';
import { parseMarkdownHead } from '../markdown-note.js';
import { MARKDOWN_NOTE_EXTENSION, NOTE_EXTENSION, RULES_FILE } from '../paths.js';
import { defaultNoteExtension, resolveInVault, type Vault } from '../vault.js';
import { withVaultWriteLock } from '../write-lock.js';
import { CollectionError, type CollectionSpec, digest, type Entry, keyFor } from './model.js';

export interface Addition {
  title: string;
  references: string[];
  path: string;
  create: boolean;
  lines: string[];
}
export interface Patch extends Addition {
  before: string | null;
  after: string;
}
async function readText(path: string) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path));
}
const changed = 'The note changed. Preview again to keep the latest edits.';
const missing = 'A collection note moved or was replaced. Restore it before retrying.';
async function inspect(path: string, folder = false) {
  try {
    const info = await lstat(path);
    if (folder ? !info.isDirectory() : !info.isFile() || info.nlink !== 1 || info.size > 8_000_000)
      throw new CollectionError('Use ordinary folders and files under 8 MB. Links are blocked.');
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function vaultKey(vault: Vault) {
  const info = await stat(vault.root);
  return digest(JSON.stringify([vault.root, info.dev, info.ino]));
}
export async function collectionRules(vault: Vault) {
  const path = join(vault.root, RULES_FILE);
  return (await inspect(path)) ? await readText(path) : '';
}

/** Only the fixed templates below can introduce links, headings or formatting. */
export function plain(text: string) {
  return text
    .normalize('NFKC')
    .replace(/[\p{C}\s]+/gu, ' ')
    .replace(/LC-[a-f0-9]{24}/gi, '(reference)')
    .replace(/https?:\/\/\S+/gi, '(link)')
    .replace(/[[\]<>`*_~\\|#]/g, '')
    .trim()
    .slice(0, 300);
}

function paragraph(text: string) {
  return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }] };
}
export type Style = { total: number; short: number; questions: number };
export function observe(entries: Entry[], previous?: Style): Style {
  return {
    total: (previous?.total ?? 0) + entries.length,
    questions: (previous?.questions ?? 0) + entries.filter((e) => e.text.includes('?')).length,
    short:
      (previous?.short ?? 0) +
      entries.filter((e) => e.text.trim().split(/\s+/).length <= 20).length,
  };
}
function observation({ total, short, questions }: Style) {
  return (
    'Writing style in this sample · ' +
    short +
    ' of ' +
    total +
    ' messages used 20 words or fewer. ' +
    questions +
    ' contained a question mark.'
  );
}

export async function planNotes(
  vault: Vault,
  spec: CollectionSpec,
  identity: string,
  entries: Entry[],
  summaries: string[],
  known: string[],
  staged: Patch[],
  previous?: Style,
  namesake = false,
) {
  const person = personBase(spec.person, identity);
  const project = `Projects/${spec.project}`;
  const targets = [
    ...(spec.kind === 'projects'
      ? []
      : [{ base: person, title: spec.person, other: project, isPerson: true }]),
    ...(spec.kind === 'people'
      ? []
      : [{ base: project, title: spec.project, other: person, isPerson: false }]),
  ];
  const patches: Patch[] = [];
  const resolved: string[] = [];
  let style = previous;
  for (const { base, title, other, isPerson } of targets) {
    const folder = base.split('/')[0] ?? '';
    await inspect(resolveInVault(vault, folder), true);
    const paths = [];
    for (const ext of [NOTE_EXTENSION, MARKDOWN_NOTE_EXTENSION])
      if (await inspect(resolveInVault(vault, base + ext))) paths.push(base + ext);
    if (paths.length > 1)
      throw new CollectionError(
        'Two notes share the same path. Resolve the duplicate formats first.',
      );
    const path = paths[0] ?? base + defaultNoteExtension(vault);
    resolved.push(path);
    if (!paths.length && known.includes(base)) throw new CollectionError(missing);
    const pending = staged.find((p) => p.path === path);
    const before =
      pending?.after ?? (paths.length ? await readText(resolveInVault(vault, path)) : null);
    const markdown = path.endsWith(MARKDOWN_NOTE_EXTENSION);
    const note = before !== null && !markdown ? parseNote(before) : null;
    const md = before !== null && markdown ? parseMarkdownHead(before) : null;
    const meta = note?.meta ?? md?.meta ?? {};
    const body = note ? blocksToText(note.blocks) : (md?.body ?? '');
    const references: string[] = [];
    const metadata: Record<string, string> = {};
    const owner = digest(base).slice(0, 16);
    const sender = person.slice('People/'.length);
    const ambiguous =
      namesake ||
      Object.values(meta).some(
        (value) =>
          typeof value === 'string' &&
          value.startsWith(`${spec.person} `) &&
          !value.startsWith(`${sender} · `) &&
          / [a-f0-9]{10} · /.test(value),
      );
    const contributor = ambiguous ? `${spec.person} (${identity.slice(6, 10)})` : spec.person;
    if (before !== null && meta.livingCollection !== owner)
      throw new CollectionError(
        `An existing note owns ${path}. Choose a different name. No notes were changed.`,
      );
    const lines: string[] = [];
    if (before === null) metadata.livingCollection = owner;
    const link = `[[${other}]]`;
    if (spec.kind === 'linked' && !known.includes(base) && !body.includes(link))
      lines.push(`${isPerson ? 'Project' : 'Contributor'} · ${link}`);
    const fresh: Entry[] = [];
    for (const [i, entry] of entries.entries()) {
      const marker = `LC-${keyFor(entry, identity)}`;
      if (Object.hasOwn(meta, marker)) continue;
      references.push(marker);
      fresh.push(entry);
      const when = `${new Date(entry.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
      const text = summaries[i] ?? entry.text;
      const origin =
        spec.source === 'whatsapp'
          ? 'WhatsApp'
          : spec.source === 'outlook'
            ? 'Outlook'
            : spec.source === 'sample'
              ? 'Sample'
              : 'Feed';
      metadata[marker] = `${sender} · ${origin} · ${entry.at}`;
      lines.push(
        [
          when,
          origin,
          ...(isPerson ? [] : [contributor]),
          summaries[i] ? 'AI summary' : 'Excerpt',
          plain(text),
        ].join(' · '),
      );
    }
    if (isPerson && fresh.length) {
      style = observe(fresh, previous);
      if (style.total >= 2) lines.push(observation(style));
    }
    if (!lines.length) continue;
    const now = vault.now();
    const tags = [isPerson ? 'person' : 'project', 'living-collection'];
    let after: string;
    if (markdown) {
      const existing = before === null ? null : frontmatterSource(before);
      if (before !== null && (!existing || /^\s*(```|~~~)/m.test(existing.body)))
        throw new CollectionError(
          'Review the Markdown header and code fences before adding updates.',
        );
      const newline = existing?.opening.endsWith('\r\n') ? '\r\n' : '\n';
      const header =
        existing?.header ??
        [
          `title: ${JSON.stringify(title)}`,
          `tags: ${JSON.stringify(tags)}`,
          `created: ${JSON.stringify(now)}`,
          '',
        ].join(newline);
      const appended = Object.entries(metadata)
        .map(([key, value]) => `${key}: ${JSON.stringify(value)}${newline}`)
        .join('');
      after =
        (existing?.opening ?? `---${newline}`) +
        header +
        appended +
        (existing?.closing ?? '---') +
        (existing?.body ?? '') +
        newline +
        newline +
        lines.join(newline + newline) +
        newline;
      const parsed = parseMarkdownHead(after);
      if (!Object.entries(metadata).every(([key, value]) => parsed.meta[key] === value))
        throw new CollectionError('Check the Markdown header before adding updates.');
    } else {
      const next = note ?? {
        version: 1,
        meta: { title, tags, created: now, updated: now },
        blocks: [],
      };
      Object.assign(next.meta, metadata);
      next.meta.updated = now;
      next.blocks.push(...lines.map(paragraph));
      after = serializeNote(next);
    }
    patches.push({ path, title, references, create: before === null, lines, before, after });
  }
  return { patches, paths: resolved, style };
}

/** Preflight the entire batch. If the process exits between files, source markers make retry safe. */
export async function applyNotes(vault: Vault, patches: Patch[], guard: () => Promise<void>) {
  return withVaultWriteLock(vault.root, async () => {
    async function check(p: Patch) {
      const file = resolveInVault(vault, p.path);
      await inspect(resolveInVault(vault, p.path.split('/')[0] ?? ''), true);
      const current = (await inspect(file)) ? await readText(file) : null;
      if (current !== p.before) throw new CollectionError(changed);
    }
    for (const patch of patches) await check(patch);
    for (const patch of patches) {
      await guard();
      await check(patch);
      await atomicWriteFile(
        resolveInVault(vault, patch.path),
        patch.after,
        patch.create
          ? 'create'
          : async () => {
              await guard();
              await check(patch);
            },
        'private',
      );
    }
  });
}

const personBase = (name: string, key: string) => `People/${name} ${key.slice(0, 10)}`;

/** Read a single verified collection note on demand. No search or lookups by title. */
export async function personContext(vault: Vault, name: string, key: string, incoming: string) {
  const base = personBase(name, key);
  if (!(await inspect(resolveInVault(vault, 'People'), true))) return { lines: [], revision: '' };
  const paths = [];
  for (const ext of [NOTE_EXTENSION, MARKDOWN_NOTE_EXTENSION]) {
    const path = resolveInVault(vault, base + ext);
    if (await inspect(path)) paths.push(path);
  }
  const path = paths[0];
  if (paths.length !== 1 || !path) return { lines: [], revision: '' };
  const raw = await readText(path);
  const note = path.endsWith(NOTE_EXTENSION) ? parseNote(raw) : parseMarkdownHead(raw);
  if (note.meta.livingCollection !== digest(base).slice(0, 16)) return { lines: [], revision: '' };
  const text = 'blocks' in note ? blocksToText(note.blocks) : note.body;
  const terms = new Set(
    (incoming.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).filter(
      (word) =>
        !/^(?:hello|thanks|thank|please|think|what|which|were|when|where|with|would|could|should|will|have|from|your|this|that|they|there|about|just|some|more|know|like|very|really|good|does|much|then|them|nice|well|want|also|only|need|look|into|been|today|again|tomorrow|yesterday)$/.test(
          word,
        ),
    ),
  );
  const lines = [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => !/^Writing style in this sample|^Project ·/i.test(s))
        .map((s) => s.replace(/^.{1,40} UTC · WhatsApp · (?:Excerpt|AI summary) · /, ''))
        .filter(
          (s) =>
            s.length >= 3 &&
            s.length < 301 &&
            !/\[\[|LC-|https?:|@|\d{5}|(?:password|secret|token|passcode|bank|medical|diagnos|private)/iu.test(
              s,
            ),
        )
        .map(plain),
    ),
  ].reverse();
  const score = (line: string) =>
    (line.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).filter((word) => terms.has(word)).length;
  return {
    lines: lines
      .filter((line) => score(line) > 0)
      .sort((a, b) => score(b) - score(a))
      .slice(0, 3),
    revision: digest(raw),
  };
}
