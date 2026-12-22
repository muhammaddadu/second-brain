/** Read-only project memory. Keep stop hooks independent of SQLite and the editor. */
import { createHash } from 'node:crypto';
import { lstat, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { readClientConfig } from './client-config.js';
import { AGENT_MEMORY_FILE, GIT_DIR } from './paths.js';

export interface LessonProposal {
  title: string;
  lesson: string;
  evidence: string;
  source: string;
}

export type LessonStatus = 'pending' | 'approved' | 'rejected' | 'retired';

export interface LessonDecision {
  status: LessonStatus;
  lesson: string;
  at: string;
}

export interface ProjectLesson extends LessonProposal {
  id: string;
  created: string;
  decisions: LessonDecision[];
  replaces?: { id: string; revision: string; kind: 'enhance' | 'supersede' };
}

export interface MemoryProject {
  root: string;
  enabled: boolean;
  lessons: ProjectLesson[];
}

export interface AgentMemory {
  version: 1;
  projects: MemoryProject[];
}

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TITLE = 120;
const MAX_LESSON = 900;
const MAX_SOURCE = 240;
const MAX_EVIDENCE = 600;

function field(value: unknown, label: string, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0'))
    throw new Error(`Enter ${label} using 1–${limit} characters.`);
  return value.trim();
}

export function proposalFields(input: LessonProposal): LessonProposal {
  return {
    title: field(input.title, 'a title', MAX_TITLE).replace(/\s+/g, ' '),
    lesson: lessonText(input.lesson),
    evidence: field(input.evidence, 'evidence', MAX_EVIDENCE),
    source: field(input.source, 'a source', MAX_SOURCE),
  };
}

export function lessonText(value: unknown) {
  return field(value, 'a lesson', MAX_LESSON);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timestamp(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function canReview(from: LessonStatus, to: LessonStatus): boolean {
  if (from === 'pending') return to === 'approved' || to === 'rejected';
  if (from === 'approved') return to === 'retired';
  return to === 'pending';
}

function validLesson(value: unknown): value is ProjectLesson {
  if (
    !record(value) ||
    typeof value.id !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(value.id) ||
    !timestamp(value.created) ||
    !Array.isArray(value.decisions)
  )
    return false;
  if (
    typeof value.title !== 'string' ||
    typeof value.lesson !== 'string' ||
    typeof value.evidence !== 'string' ||
    typeof value.source !== 'string'
  )
    return false;
  proposalFields({
    title: value.title,
    lesson: value.lesson,
    evidence: value.evidence,
    source: value.source,
  });
  const link = value.replaces;
  if (
    link !== undefined &&
    (!record(link) ||
      typeof link.id !== 'string' ||
      typeof link.revision !== 'string' ||
      !/^[a-f0-9]{64}$/.test(link.revision) ||
      (link.kind !== 'enhance' && link.kind !== 'supersede'))
  )
    return false;
  let previous: LessonStatus = 'pending';
  for (const decision of value.decisions) {
    if (!record(decision) || !timestamp(decision.at)) return false;
    const status = decision.status;
    if (
      status !== 'approved' &&
      status !== 'rejected' &&
      status !== 'retired' &&
      status !== 'pending'
    )
      return false;
    if (!canReview(previous, status)) return false;
    lessonText(decision.lesson);
    previous = status;
  }
  return true;
}

function validStore(value: unknown): value is AgentMemory {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.projects)) return false;
  const roots = new Set<string>();
  const ids = new Set<string>();
  for (const project of value.projects) {
    if (
      !record(project) ||
      typeof project.root !== 'string' ||
      !isAbsolute(project.root) ||
      dirname(project.root) === project.root ||
      roots.has(project.root) ||
      typeof project.enabled !== 'boolean' ||
      !Array.isArray(project.lessons)
    )
      return false;
    roots.add(project.root);
    // Proposals are prepended. A link must point to an older lesson in this project.
    const older = new Set<string>();
    for (const item of [...project.lessons].reverse()) {
      if (!validLesson(item) || ids.has(item.id)) return false;
      if (item.replaces && !older.has(item.replaces.id)) return false;
      older.add(item.id);
      ids.add(item.id);
    }
  }
  return true;
}

export function assertMemorySize(bytes: number) {
  if (bytes > MAX_FILE_BYTES)
    throw new Error(
      `${AGENT_MEMORY_FILE} exceeds 4 MiB. Back it up and archive older entries before continuing.`,
    );
}

export async function readMemoryFile(
  root: string,
): Promise<{ memory: AgentMemory; raw: string | null }> {
  const path = join(root, AGENT_MEMORY_FILE);
  try {
    const info = await lstat(path);
    if (!info.isFile()) throw new Error('Agent memory requires a regular file.');
    assertMemorySize(info.size);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return { memory: { version: 1, projects: [] }, raw: null };
    throw error;
  }
  const raw = await readClientConfig(path);
  if (raw === null) throw new Error('Agent memory changed. Refresh and try again.');
  assertMemorySize(Buffer.byteLength(raw));
  try {
    const parsed: unknown = JSON.parse(raw);
    if (validStore(parsed)) return { memory: parsed, raw };
  } catch {
    // Never reset or replace an unrecognised file.
  }
  throw new Error(`Cannot read ${AGENT_MEMORY_FILE}. Check the file before making changes.`);
}

/** Stop at a nested repository boundary. Never infer a project from the hook process's cwd. */
export async function resolveMemoryProject(memory: AgentMemory, cwd: string | undefined) {
  if (!cwd || !isAbsolute(cwd) || !memory.projects.some((p) => p.enabled)) return undefined;
  let dir = await realpath(cwd);
  if (!(await stat(dir)).isDirectory()) return undefined;
  for (;;) {
    const project = memory.projects.find((item) => item.root === dir);
    if (project) return project.enabled ? project : undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    try {
      await lstat(join(dir, GIT_DIR));
      return undefined;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    dir = parent;
  }
}

export async function activeMemoryProject(root: string, cwd: string | undefined) {
  if (!cwd) return undefined;
  return resolveMemoryProject((await readMemoryFile(root)).memory, cwd);
}

export function lessonRevision(item: ProjectLesson) {
  return createHash('sha256').update(JSON.stringify(item)).digest('hex');
}
