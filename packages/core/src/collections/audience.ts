import { z } from 'zod';
import {
  type Audience,
  audienceSchema,
  CollectionError,
  digest,
  directRecipient,
} from './model.js';
import type { Contact } from './sources.js';

export const snapshotSchema = z
  .strictObject({
    audience: audienceSchema,
    baseline: z.array(z.string().regex(directRecipient)),
    enrolled: z.number().int().nonnegative(),
    accountLabel: z.string(),
  })
  .refine(({ audience, baseline }) => {
    const ids = new Set(baseline);
    return (
      ids.size === baseline.length &&
      (audience.mode !== 'selected' ||
        (ids.size === audience.include.length && audience.include.every((id) => ids.has(id))))
    );
  });
export type Snapshot = z.infer<typeof snapshotSchema>;

export function captureAudience(
  input: Audience,
  contacts: Contact[],
  account: string,
  label: string,
  now: number,
): Snapshot {
  const parsed = audienceSchema.safeParse(input);
  if (!parsed.success) throw new CollectionError('Check the direct numbers and exclusions.');
  const audience = parsed.data;
  const known = new Set(contacts.filter((c) => validNumber(account, c.scope)).map((c) => c.scope));
  const baseline = audience.mode === 'selected' ? [...audience.include] : [...known].sort();
  if (
    audience.include.some((scope) => !known.has(scope)) ||
    (audience.mode === 'existing' && !baseline.some((scope) => !audience.exclude.includes(scope)))
  )
    throw new CollectionError('Choose a WhatsApp contact from this account.');
  return { audience, baseline, enrolled: now, accountLabel: label };
}
export function validNumber(account: string, scope: string) {
  return directRecipient.test(scope) && digest(scope.split('@')[0] ?? '') !== account;
}
export function matchesAudience(snapshot: Snapshot, account: string) {
  const { audience, baseline, enrolled } = snapshot;
  const excluded = new Set(audience.exclude),
    existing = new Set(baseline),
    selected = new Set(audience.include);
  return (scope: string, firstAt?: number) => {
    if (!validNumber(account, scope) || excluded.has(scope)) return false;
    switch (audience.mode) {
      case 'selected':
        return selected.has(scope);
      case 'existing':
        return existing.has(scope);
      case 'everyone':
        return true;
      case 'new':
        return !existing.has(scope) && (firstAt === undefined || firstAt > enrolled);
    }
  };
}
export function overlaps(a: Snapshot, b: Snapshot, account: string) {
  const open = (s: Snapshot) => s.audience.mode === 'everyone' || s.audience.mode === 'new';
  if (open(a) && open(b)) return true;
  const left = matchesAudience(a, account),
    right = matchesAudience(b, account);
  return (open(a) ? b.baseline : a.baseline).some((id) => left(id) && right(id));
}
export function excludeNumber(audience: Audience, scope: string) {
  if (!directRecipient.test(scope) || audience.mode === 'selected')
    throw new CollectionError('Choose a direct phone number for this collection.');
  return { ...audience, exclude: [...new Set([...audience.exclude, scope])] };
}
export function sameDirectory(snapshot: Snapshot, current: Contact[], account: string) {
  if (snapshot.audience.mode === 'selected') return true;
  const next = captureAudience(
    snapshot.audience,
    current,
    account,
    snapshot.accountLabel,
    snapshot.enrolled,
  );
  return JSON.stringify(next.baseline) === JSON.stringify(snapshot.baseline);
}
