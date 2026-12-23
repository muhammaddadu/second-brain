import { createHash } from 'node:crypto';
import { z } from 'zod';

export const directRecipient = /^[1-9]\d{0,14}@s\.whatsapp\.net$/;
export const audienceMode = z.enum(['selected', 'existing', 'everyone', 'new']);
const addresses = z
  .array(z.string().regex(directRecipient))
  .refine((ids) => new Set(ids).size === ids.length);
export const audienceSchema = z
  .strictObject({ mode: audienceMode, include: addresses, exclude: addresses })
  .refine((a) =>
    a.mode === 'selected' ? a.include.length > 0 && a.exclude.length === 0 : a.include.length === 0,
  );
export type Audience = z.infer<typeof audienceSchema>;
export const providers = z.enum(['whatsapp', 'outlook', 'file', 'sample']);
export const kinds = z.enum(['people', 'projects', 'linked']);
const label = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((value) => !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value))
  .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'()-]*$/u);
const sender = z.string().trim().min(1).max(254);
const contact = z.object({ person: label, scope: sender }).strict();
export const collectionSpec = z
  .object({
    kind: kinds,
    source: providers,
    person: label,
    project: label,
    scope: sender,
    audience: audienceSchema.optional(),
    additional: z.array(contact).max(7).optional(),
    agent: z.enum(['local', 'codex', 'claude']),
    depth: z.enum(['brief', 'detailed']),
    minutes: z.union([z.literal(15), z.literal(30), z.literal(60), z.literal(1440)]),
    host: z.enum(['manual', 'desktop', 'external']),
    days: z.union([z.literal(1), z.literal(7), z.literal(30)]),
  })
  .strict()
  .refine((s) => s.host !== 'external' || s.agent !== 'local')
  .refine((s) => {
    if (s.audience)
      return (
        s.source === 'whatsapp' &&
        s.audience.mode !== 'selected' &&
        s.scope === 'all' &&
        !s.additional
      );
    const scopes = [s, ...(s.additional ?? [])].map((c) =>
      s.source === 'outlook' ? c.scope.toLowerCase() : c.scope,
    );
    if (new Set(scopes).size !== scopes.length || (s.source === 'sample' && scopes.length > 1))
      return false;
    if (s.source === 'outlook') return scopes.every((value) => z.email().safeParse(value).success);
    if (s.source === 'whatsapp')
      return scopes.every((value) => /^\d+@(s\.whatsapp\.net|lid)$/.test(value));
    return true;
  });
export type CollectionSpec = z.infer<typeof collectionSpec>;
export type CollectionSource = CollectionSpec['source'];
export type CollectionKind = CollectionSpec['kind'];
export const feed = z
  .array(
    z.object({
      id: z.string().min(1).max(512),
      at: z.string().datetime({ offset: true }),
      sender: z.string().min(1).max(254),
      text: z.string().trim().min(1).max(16000),
    }),
  )
  .max(5000);
export type Entry = z.infer<typeof feed>[number];

export function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}
export function identity(spec: CollectionSpec, account: string) {
  return digest(
    JSON.stringify([
      spec.source,
      account,
      spec.source === 'outlook' ? spec.scope.toLowerCase() : spec.scope,
    ]),
  );
}
export function keyFor(entry: Entry, identity: string) {
  return digest(JSON.stringify([identity, entry.id])).slice(0, 24);
}
export function selectEntries(
  spec: CollectionSpec,
  entries: Entry[],
  identity: string,
  seen: string[],
  since: number,
  now: number,
) {
  const ids = new Set(seen);
  return feed
    .parse(entries)
    .filter((e) => {
      const key = keyFor(e, identity);
      if (
        (spec.source === 'outlook'
          ? e.sender.toLowerCase() !== spec.scope.toLowerCase()
          : e.sender !== spec.scope) ||
        ids.has(key) ||
        Date.parse(e.at) < since ||
        Date.parse(e.at) > now
      )
        return false;
      ids.add(key);
      return true;
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(0, 25);
}

export class CollectionError extends Error {}
export const sampleEntries = (now: number): Entry[] => [
  {
    id: 'walk-1',
    at: new Date(now - 3600000).toISOString(),
    sender: 'trail',
    text: 'The ridge map is ready. Can you check it in flight mode?',
  },
  {
    id: 'walk-2',
    at: new Date(now - 2400000).toISOString(),
    sender: 'trail',
    text: 'I confirmed the footbridge is open. The detour can come off the map.',
  },
  {
    id: 'walk-3',
    at: new Date(now - 1200000).toISOString(),
    sender: 'trail',
    text: 'Could we send the new route to the walking group on Friday?',
  },
];

export function setupCollection(source: unknown, kind: unknown) {
  const provider = providers.parse(source ?? 'sample');
  const choice = kinds.parse(kind ?? 'linked');
  return {
    url: `secondbrain://collections/${provider}/${choice}`,
    instructions:
      'Open this link with the right vault active. Ask the owner to choose the source, senders and destination, then review the vault rules and proposed changes. Only the owner can authorise access. Never paste tokens, QR codes or messages into chat.',
  };
}
