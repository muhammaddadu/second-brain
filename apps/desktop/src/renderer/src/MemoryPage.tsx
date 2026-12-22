import type { LessonStatus, MemoryInbox, ReviewLesson } from '@brain/core';
import { AGENT_MEMORY_FILE } from '@brain/core/paths';
import { Check, FolderClosed, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

const primary =
  'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm bg-ink text-paper hover:opacity-90 disabled:opacity-50';
const secondary =
  'rounded-lg border border-edge text-ink hover:bg-edge/50 px-3 py-1.5 text-sm disabled:opacity-50';
const groups = ['Inbox', 'Approved', 'History'] as const;
type Group = (typeof groups)[number];
type Lesson = MemoryInbox[number]['lessons'][number];

function message(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method .*?: Error: /, '')
    : 'Unable to update agent memory.';
}

export function useMemory(root: string): {
  projects: MemoryInbox | null;
  root: string;
  pending: number;
  refresh: () => Promise<void>;
  error: string;
} {
  const [projects, setProjects] = useState<MemoryInbox | null>(null);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const data = await window.vault.memoryInbox(root);
      if (id === sequence.current) {
        setProjects(data);
        setError('');
      }
    } catch (e) {
      if (id === sequence.current) setError(message(e));
    }
  }, [root]);
  useEffect(() => {
    const unsubscribe = window.vault.onVaultChange(({ path }) => {
      if (path === AGENT_MEMORY_FILE) void refresh();
    });
    void refresh();
    return () => {
      sequence.current++;
      unsubscribe();
    };
  }, [refresh]);
  const pending =
    projects?.reduce((sum, p) => sum + p.lessons.filter((l) => l.status === 'pending').length, 0) ??
    0;
  return { projects, root, pending, refresh, error };
}

function projectName(root: string) {
  return root.split(/[\\/]/).at(-1);
}

function LessonRow({
  item,
  project,
  busy,
  review,
}: {
  item: Lesson;
  project: MemoryInbox[number];
  busy: boolean;
  review: (decision: ReviewLesson) => void;
}) {
  const [editing, setEditing] = useState<{ text: string; revision: string } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const isEditing = !!editing;
  useEffect(() => {
    if (isEditing) field.current?.focus();
  }, [isEditing]);
  const stale = editing && editing.revision !== item.revision;
  const decide = (status: LessonStatus) =>
    review({
      id: item.id,
      revision: item.revision,
      status,
      ...(editing ? { lesson: editing.text } : {}),
    });
  const last = item.decisions.at(-1);
  const prior = project.lessons.find((l) => l.id === item.replaces?.id);
  return (
    <article className="border-edge border-b py-5 text-sm wrap-anywhere">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink/75">
        <span className="font-medium text-ink" title={project.root}>
          {projectName(project.root)}
        </span>
        {!project.enabled && <span>Paused</span>}
        <span>·</span>
        <time dateTime={last?.at ?? item.created}>
          {new Date(last?.at ?? item.created).toLocaleDateString(undefined, {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })}
        </time>
        {last && <span className="capitalize">· {item.status}</span>}
      </div>
      <h2 className="mt-2 text-lg font-semibold">{item.title}</h2>
      {item.replacedBy && <p className="mt-2 text-ink/75">Replaced by “{item.replacedBy}”</p>}
      {prior && (
        <details className="mt-2 text-ink/75">
          <summary className="cursor-pointer">
            {item.replaces?.kind === 'enhance' ? 'Expands' : 'Replaces'} “{prior.title}”{' '}
            {item.status === 'pending' && 'on approval'}
          </summary>
          <p className="mt-2 whitespace-pre-wrap">{prior.text}</p>
        </details>
      )}
      {editing ? (
        <textarea
          ref={field}
          aria-label="Lesson"
          className="mt-2 block w-full rounded-lg border border-edge bg-raised p-3 leading-relaxed"
          rows={4}
          value={editing.text}
          onChange={(e) => setEditing({ ...editing, text: e.target.value })}
        />
      ) : (
        <p className="mt-1 whitespace-pre-wrap leading-relaxed text-ink">{item.text}</p>
      )}
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm leading-relaxed">
        <dt className="text-ink/75">Evidence</dt>
        <dd className="whitespace-pre-wrap">{item.evidence}</dd>
        <dt className="text-ink/75">Source</dt>
        <dd>{item.source}</dd>
      </dl>
      {last && (
        <details className="mt-3 text-xs text-ink/75">
          <summary className="cursor-pointer">Review history</summary>
          <p className="my-2">
            Proposed · {new Date(item.created).toLocaleString()} — {item.lesson}
          </p>
          {item.decisions.map((d) => (
            <p key={d.at} className="my-2">
              <span className="capitalize">{d.status}</span> · {new Date(d.at).toLocaleString()} —{' '}
              {d.lesson}
            </p>
          ))}
        </details>
      )}
      {stale && <p role="alert">This lesson changed. Cancel and review the latest version.</p>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {item.replacedBy ? null : item.status === 'pending' ? (
          <>
            <button
              type="button"
              disabled={busy || !!stale || (!!editing && !editing.text.trim())}
              className={primary}
              onClick={() => decide('approved')}
            >
              <Check size={15} aria-hidden />
              {editing ? 'Save and approve' : 'Approve'}
            </button>
            <button
              type="button"
              disabled={busy}
              className={secondary}
              onClick={() =>
                setEditing(editing ? null : { text: item.text, revision: item.revision })
              }
            >
              {editing ? 'Cancel' : 'Edit'}
            </button>
            {!editing && (
              <button
                type="button"
                disabled={busy}
                className="text-ink/75 hover:text-ink px-2 py-2"
                onClick={() => decide('rejected')}
              >
                Reject
              </button>
            )}
          </>
        ) : item.status === 'approved' ? (
          <button
            type="button"
            disabled={busy}
            className={secondary}
            onClick={() => decide('retired')}
          >
            Retire
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            className={secondary}
            onClick={() => decide('pending')}
          >
            Return to inbox
          </button>
        )}
      </div>
    </article>
  );
}

export function MemoryPage({ memory }: { memory: ReturnType<typeof useMemory> }) {
  const { projects, root, refresh, pending, error } = memory;
  const [group, setGroup] = useState<Group>('Inbox');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem('');
    try {
      await work();
    } catch (e) {
      setProblem(message(e));
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  const rows =
    projects?.flatMap((project) =>
      project.lessons
        .filter((l) =>
          group === 'Inbox'
            ? l.status === 'pending'
            : group === 'Approved'
              ? l.status === 'approved'
              : l.status === 'retired' || l.status === 'rejected',
        )
        .map((item) => ({ item, project })),
    ) ?? [];
  const add = (
    <button
      type="button"
      disabled={busy || !!error}
      className={projects?.length ? secondary : primary}
      onClick={() => void act(() => window.vault.addMemoryProject(root))}
    >
      <span className="flex items-center gap-1.5">
        <Plus size={15} aria-hidden />
        Add project
      </span>
    </button>
  );
  return (
    <div className="animate-fade mx-auto max-w-3xl px-6 py-8 lg:px-10">
      <h1 className="font-serif text-3xl font-semibold">Agent memory</h1>
      <p className="mt-2 text-sm leading-relaxed text-ink/75">
        Only lessons you approve can return in future prompts for the same project.
      </p>
      {(problem || error) && (
        <div role="alert" className="my-4 text-sm wrap-anywhere">
          {problem || error}{' '}
          <button
            type="button"
            className={secondary}
            onClick={() => {
              setProblem('');
              void refresh();
            }}
          >
            Refresh
          </button>
        </div>
      )}
      {!projects ? (
        !error && (
          <p role="status" className="mt-8">
            Loading…
          </p>
        )
      ) : (
        <>
          {projects.length > 0 && (
            <>
              <div className="mt-6 flex flex-wrap gap-x-5 border-b border-edge">
                {groups.map((label) => (
                  <button
                    type="button"
                    key={label}
                    aria-pressed={group === label}
                    className={`border-b-2 py-2 text-sm ${group === label ? 'border-accent text-ink font-medium' : 'border-transparent text-ink/75 hover:text-ink'}`}
                    onClick={() => setGroup(label)}
                  >
                    {label}
                    {label === 'Inbox' && pending > 0 ? ` (${pending})` : ''}
                  </button>
                ))}
              </div>
              {rows.length === 0 && (
                <p role="status" className="py-8 text-sm text-ink/75 border-b border-edge">
                  {group === 'Inbox'
                    ? 'No lessons to review. New proposals from connected agents will appear here.'
                    : group === 'Approved'
                      ? 'No approved lessons yet.'
                      : 'Rejected and retired lessons will appear here.'}
                </p>
              )}
              {rows.map(({ item, project }) => (
                <LessonRow
                  key={item.id}
                  project={project}
                  item={item}
                  busy={busy || !!error}
                  review={(decision) =>
                    void act(() => window.vault.reviewLesson(root, project.root, decision))
                  }
                />
              ))}
            </>
          )}
          <section className="mt-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-semibold">
                {projects.length ? 'Projects' : 'Choose a project to get started'}
              </h2>
              {projects.length > 0 && add}
            </div>
            {projects.map((project) => (
              <div
                key={project.root}
                className="flex items-center gap-3 border-b border-edge py-3 text-sm"
              >
                <FolderClosed size={17} aria-hidden className="shrink-0 text-ink/75" />
                <div className="min-w-0 flex-1 wrap-anywhere">
                  <div className="font-medium">
                    {projectName(project.root)}
                    {!project.enabled && ' · Paused'}
                  </div>
                  <div className="text-xs text-ink/75">{project.root}</div>
                </div>
                <button
                  type="button"
                  className={secondary}
                  disabled={busy || !!error}
                  onClick={() =>
                    void act(() =>
                      window.vault.setMemoryEnabled(root, project.root, !project.enabled),
                    )
                  }
                >
                  {project.enabled ? 'Pause' : 'Resume'}
                </button>
              </div>
            ))}
            <p className="mt-3 text-sm text-ink/75 leading-relaxed">
              Agents can propose and recall lessons in the folders you add. Pause to stop both. For
              automatic recall, choose a key term match in Settings. Your agent may send approved
              text to its AI provider.
            </p>
            <p className="mt-2 mb-4 text-xs leading-relaxed text-ink/75">
              This vault stores paths, lessons and evidence in <code>{AGENT_MEMORY_FILE}</code>.
              Adding a project excludes the file in Git repositories. Keep it out of cloud sync.
            </p>
            {projects.length === 0 && add}
          </section>
        </>
      )}
    </div>
  );
}
