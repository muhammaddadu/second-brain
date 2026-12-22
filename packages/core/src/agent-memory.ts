import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { boundedExcerpts, matchingNotes, type RecallNote } from './ambient.js';
import { atomicWriteFile } from './atomic.js';
import { readClientConfig, writeClientConfig } from './client-config.js';
import { NoteConflictError } from './errors.js';
import {
  duplicateLesson,
  lessonReference,
  matchResult,
  replacedLessons,
  similarLesson,
} from './lesson-matching.js';
import {
  type AgentMemory,
  activeMemoryProject,
  assertMemorySize,
  canReview,
  type LessonProposal,
  type LessonStatus,
  lessonRevision,
  lessonText,
  type ProjectLesson,
  proposalFields,
  readMemoryFile,
  resolveMemoryProject,
} from './memory-read.js';
import { AGENT_MEMORY_FILE, GIT_DIR } from './paths.js';
import { pathExists, type Vault } from './vault.js';
import { withVaultWriteLock } from './write-lock.js';

export interface ReviewLesson {
  id: string;
  revision: string;
  status: LessonStatus;
  lesson?: string;
}

export async function memoryInbox(vault: Vault) {
  const { memory } = await readMemoryFile(vault.root);
  return memory.projects.map((project) => {
    const replaced = replacedLessons(project.lessons);
    return {
      ...project,
      lessons: project.lessons.map((item) => ({
        ...item,
        replacedBy: replaced.get(item.id),
        status: replaced.has(item.id)
          ? ('retired' as const)
          : (item.decisions.at(-1)?.status ?? 'pending'),
        text: item.decisions.at(-1)?.lesson ?? item.lesson,
        revision: lessonRevision(item),
      })),
    };
  });
}

export type MemoryInbox = Awaited<ReturnType<typeof memoryInbox>>;

async function changeMemory<T>(vault: Vault, edit: (memory: AgentMemory) => Promise<T>) {
  return withVaultWriteLock(vault.root, async () => {
    const { memory, raw } = await readMemoryFile(vault.root);
    const result = await edit(memory);
    const contents = `${JSON.stringify(memory, null, 2)}\n`;
    assertMemorySize(Buffer.byteLength(contents));
    if (contents !== raw)
      await writeClientConfig(join(vault.root, AGENT_MEMORY_FILE), raw, contents);
    return result;
  });
}

// Add a vault-local exclusion before storing private evidence in a Git working tree.
// Do not follow a symlinked ignore file or replace a concurrent edit.
async function excludeMemoryFromGit(root: string) {
  for (let dir = root; ; dir = dirname(dir)) {
    if (await pathExists(join(dir, GIT_DIR))) break;
    if (dirname(dir) === dir) return;
  }
  const file = join(root, '.gitignore');
  const previous = await readClientConfig(file);
  const entry = `/${AGENT_MEMORY_FILE}`;
  if (previous?.split(/\r?\n/).some((line) => line === entry || line === AGENT_MEMORY_FILE)) return;
  const prefix = previous && !previous.endsWith('\n') ? '\n' : '';
  await atomicWriteFile(
    file,
    `${previous ?? ''}${prefix}${entry}\n`,
    previous === null
      ? 'create'
      : async () => {
          if ((await readClientConfig(file)) !== previous)
            throw new Error('The Git ignore file changed. Try again.');
        },
  );
}

/** Only the desktop exposes registration and decisions. Disabling also works offline. */
export async function setMemoryProject(
  vault: Vault,
  directory: string,
  enabled: boolean,
  options: { existingOnly?: boolean } = {},
) {
  if (!isAbsolute(directory) || typeof enabled !== 'boolean')
    throw new Error('Choose a project directory.');
  const root = enabled ? await realpath(directory) : directory;
  if (enabled && (root === dirname(root) || !(await stat(root)).isDirectory()))
    throw new Error('Choose a project folder.');
  await changeMemory(vault, async (memory) => {
    const project = memory.projects.find((p) => p.root === root);
    if (enabled && !options.existingOnly) await excludeMemoryFromGit(vault.root);
    if (project) project.enabled = enabled;
    else if (enabled && !options.existingOnly) memory.projects.push({ root, enabled, lessons: [] });
    else throw new Error('Unknown project.');
  });
  return root;
}

export interface ProposalOptions {
  enhance?: string | undefined;
  supersede?: string | undefined;
  distinct?: string | undefined;
}

function pendingUpdate(items: ProjectLesson[], id: string) {
  return items.find(
    (item) =>
      item.replaces?.id === id && (item.decisions.at(-1)?.status ?? 'pending') === 'pending',
  );
}

function approvedTarget(items: ProjectLesson[], link: NonNullable<ProjectLesson['replaces']>) {
  const target = items.find((item) => item.id === link.id);
  if (
    !target ||
    lessonRevision(target) !== link.revision ||
    target.decisions.at(-1)?.status !== 'approved' ||
    replacedLessons(items).has(target.id)
  )
    throw new NoteConflictError(
      'The approved lesson changed. Check the current guidance before proposing an update.',
    );
  return target;
}

/** A match never grants permission to change an existing decision. */
export async function proposeLesson(
  vault: Vault,
  cwd: string,
  proposal: LessonProposal,
  options: ProposalOptions = {},
) {
  const input = proposalFields(proposal);
  const actions = (['enhance', 'supersede', 'distinct'] as const).filter(
    (k) => options[k] !== undefined,
  );
  if (actions.length > 1) throw new Error('Choose only one of enhance, supersede or distinct.');
  const action = actions[0];
  return changeMemory(vault, async (memory) => {
    const project = await resolveMemoryProject(memory, cwd);
    if (!project)
      throw new Error(
        'Agent memory is off for this project. The owner can enable it in Agent memory.',
      );
    const items = project.lessons;
    const duplicate = duplicateLesson(items, input.lesson);
    if (duplicate) return { id: duplicate.id, created: false };
    const replaced = replacedLessons(items);
    const active = items.filter((item) => !replaced.has(item.id));
    let replaces: ProjectLesson['replaces'];
    if (action) {
      const reference = options[action];
      const target = active.find((item) => reference === lessonReference(item));
      if (!target)
        throw new NoteConflictError('Invalid or stale lesson reference for this project.');
      if (action !== 'distinct') {
        replaces = { kind: action, id: target.id, revision: lessonRevision(target) };
        approvedTarget(items, replaces);
        const pending = pendingUpdate(items, target.id);
        if (pending) return matchResult(pending);
      } else if (similarLesson(active, input)?.id !== target.id) {
        throw new NoteConflictError('Check the closest match before submitting a distinct lesson.');
      }
    } else {
      const match = similarLesson(active, input);
      if (match) return matchResult(match);
    }
    const id = randomUUID();
    items.unshift({
      ...input,
      id,
      created: vault.now(),
      decisions: [],
      ...(replaces ? { replaces } : {}),
    });
    return { id, created: true };
  });
}

export async function reviewLesson(vault: Vault, root: string, review: ReviewLesson) {
  await changeMemory(vault, async (memory) => {
    const project = memory.projects.find((p) => p.root === root);
    const item = project?.lessons.find((l) => l.id === review.id);
    if (
      !project ||
      !item ||
      lessonRevision(item) !== review.revision ||
      replacedLessons(project.lessons).has(item.id)
    )
      throw new NoteConflictError('This proposal changed. Refresh before reviewing it.');
    const last = item.decisions.at(-1);
    if (!canReview(last?.status ?? 'pending', review.status))
      throw new Error('Invalid review action.');
    const saved = last?.lesson ?? item.lesson;
    const lesson = review.status === 'approved' ? lessonText(review.lesson ?? saved) : saved;
    if (
      review.status === 'approved' &&
      duplicateLesson(
        project.lessons.filter(
          (other) => other !== item && other.decisions.at(-1)?.status === 'approved',
        ),
        lesson,
      )
    )
      throw new Error('This guidance is already approved. Edit the proposal or reject it.');
    const at = vault.now();
    if (
      item.replaces &&
      !item.decisions.some((d) => d.status === 'approved') &&
      review.status !== 'rejected'
    ) {
      const target = approvedTarget(project.lessons, item.replaces);
      const pending = pendingUpdate(project.lessons, target.id);
      if (pending && pending !== item)
        throw new NoteConflictError('Another update is pending review.');
      if (review.status === 'approved') {
        target.decisions.push({
          status: 'retired',
          lesson: target.decisions.at(-1)?.lesson ?? target.lesson,
          at,
        });
      }
    }
    item.decisions.push({ status: review.status, lesson, at });
  });
}

/** Only reviewed text crosses the prompt boundary. Evidence and source stay in the inbox. */
export async function recallLessons(
  vault: Vault,
  cwd: string | undefined,
  prompt: string,
  minimum = 75,
): Promise<RecallNote[]> {
  const project = await activeMemoryProject(vault.root, cwd);
  if (!project) return [];
  const notes: RecallNote[] = [];
  const replaced = replacedLessons(project.lessons);
  for (const item of project.lessons) {
    if (replaced.has(item.id)) continue;
    const last = item.decisions.at(-1);
    if (last?.status === 'approved')
      notes.push({
        path: `${AGENT_MEMORY_FILE}#${item.id}`,
        title: item.title,
        excerpt: last.lesson,
      });
  }
  return boundedExcerpts(matchingNotes(prompt, notes, minimum, false)).map((entry) => entry.note);
}
