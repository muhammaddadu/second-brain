import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { boundedExcerpts, matchingNotes, type RecallNote } from './ambient.js';
import { atomicWriteFile } from './atomic.js';
import { readClientConfig, writeClientConfig } from './client-config.js';
import { NoteConflictError } from './errors.js';
import {
  type AgentMemory,
  activeMemoryProject,
  assertMemorySize,
  canReview,
  type LessonProposal,
  type LessonStatus,
  lessonRevision,
  lessonText,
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
  return memory.projects.map((project) => ({
    ...project,
    lessons: project.lessons.map((item) => ({
      ...item,
      status: item.decisions.at(-1)?.status ?? 'pending',
      text: item.decisions.at(-1)?.lesson ?? item.lesson,
      revision: lessonRevision(item),
    })),
  }));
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

function normalise(text: string) {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Retrying a submission cannot approve, reopen or rewrite an earlier decision. */
export async function proposeLesson(vault: Vault, cwd: string, proposal: LessonProposal) {
  const input = proposalFields(proposal);
  const key = normalise(input.lesson);
  return changeMemory(vault, async (memory) => {
    const project = await resolveMemoryProject(memory, cwd);
    if (!project)
      throw new Error(
        'Agent memory is off for this project. The owner can enable it in Agent memory.',
      );
    const existing = project.lessons.find(
      (item) =>
        normalise(item.lesson) === key || normalise(item.decisions.at(-1)?.lesson ?? '') === key,
    );
    if (existing) return { id: existing.id, created: false };
    const id = randomUUID();
    project.lessons.unshift({ ...input, id, created: vault.now(), decisions: [] });
    return { id, created: true };
  });
}

export async function reviewLesson(vault: Vault, root: string, review: ReviewLesson) {
  await changeMemory(vault, async (memory) => {
    const project = memory.projects.find((p) => p.root === root);
    const item = project?.lessons.find((l) => l.id === review.id);
    if (!item || lessonRevision(item) !== review.revision)
      throw new NoteConflictError('This proposal changed. Refresh before reviewing it.');
    const last = item.decisions.at(-1);
    if (!canReview(last?.status ?? 'pending', review.status))
      throw new Error('Invalid review action.');
    const saved = last?.lesson ?? item.lesson;
    const lesson = review.status === 'approved' ? lessonText(review.lesson ?? saved) : saved;
    item.decisions.push({ status: review.status, lesson, at: vault.now() });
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
  for (const item of project.lessons) {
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
