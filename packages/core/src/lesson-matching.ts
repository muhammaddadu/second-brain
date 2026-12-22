import { promptSearchTerms } from './ambient.js';
import { type LessonProposal, lessonRevision, type ProjectLesson } from './memory-read.js';

const MIN_COMMON_TERMS = 5;
const MIN_OVERLAP = 0.75;

function key(text: string) {
  return text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function duplicateLesson(items: ProjectLesson[], text: string) {
  const wanted = key(text);
  return items.find(
    (item) => key(item.lesson) === wanted || item.decisions.some((d) => key(d.lesson) === wanted),
  );
}

/** Overlap is a request for clarification, never proof that two instructions agree. */
export function similarLesson(items: ProjectLesson[], input: LessonProposal) {
  const title = key(input.title);
  const same = items.filter((item) => key(item.title) === title);
  const sameTitle =
    same.find((item) =>
      ['pending', 'approved'].includes(item.decisions.at(-1)?.status ?? 'pending'),
    ) ?? same[0];
  if (sameTitle) return sameTitle;
  const terms = new Set(promptSearchTerms(input.lesson, Infinity));
  if (terms.size < MIN_COMMON_TERMS) return;
  let best: ProjectLesson | undefined;
  let score = MIN_OVERLAP;
  for (const item of items) {
    const words = promptSearchTerms(item.decisions.at(-1)?.lesson ?? item.lesson, Infinity);
    const common = words.filter((word) => terms.has(word)).length;
    if (common < MIN_COMMON_TERMS) continue;
    const overlap = common / Math.min(terms.size, words.length);
    if (overlap >= score && (!best || overlap > score)) {
      best = item;
      score = overlap;
    }
  }
  return best;
}

export function lessonReference(item: ProjectLesson) {
  return `${item.id}:${lessonRevision(item)}`;
}

export function matchResult(item: ProjectLesson) {
  const last = item.decisions.at(-1);
  return {
    id: item.id,
    created: false,
    match: 'similar',
    status: last?.status ?? 'pending',
    reference: lessonReference(item),
    ...(last?.status === 'approved' ? { current: { title: item.title, lesson: last.lesson } } : {}),
  };
}

/** Also respect decisions written by v1 clients that only append to the reviewed row. */
export function replacedLessons(items: ProjectLesson[]) {
  const replaced = new Map<string, string>();
  for (const item of items) {
    if (item.replaces && item.decisions.some((d) => d.status === 'approved'))
      replaced.set(item.replaces.id, item.title);
  }
  return replaced;
}
