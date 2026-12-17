import type { EditorNote } from '@brain/core';
import { noteDisplayName } from '@brain/core/paths';
import { FileWarning } from 'lucide-react';
import { useEffect, useState } from 'react';

type Recovery = Extract<EditorNote, { recovery: unknown }>;

/** Kept separate from the rich editor so it can never autosave a partial note. */
export function HeaderRecovery({
  path,
  snapshot,
  onReload,
}: {
  path: string;
  snapshot: Recovery;
  onReload: () => void;
}) {
  const { recovery, hash, root } = snapshot;
  const original = recovery.header.replace(/\r\n/g, '\n');
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(
    () =>
      window.vault.onVaultChange((change) => {
        if (change.path !== path || change.hash === hash) return;
        if (draft === null) onReload();
        else setChanged(true);
      }),
    [path, hash, draft, onReload],
  );

  async function save() {
    if (draft === null || changed || saving) return;
    setSaving(true);
    try {
      const result = await window.vault.repairFrontmatter(path, draft, hash, root);
      if (result.status === 'saved') onReload();
      else if (result.status === 'conflict') setChanged(true);
      else setError(result.hint);
    } catch {
      setError('Couldn’t save the header. Check that the file is still there and you can edit it.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="mx-auto max-w-3xl px-5 py-6 lg:px-10 lg:py-8" data-testid="header-recovery">
      <h1 className="mb-4 wrap-anywhere font-serif text-3xl font-semibold">
        {noteDisplayName(path)}
      </h1>
      <section className="border-edge bg-surface mb-7 rounded-xl border p-4 text-sm">
        <h2 className="flex items-center gap-2 font-semibold">
          <FileWarning className="text-accent" size={17} aria-hidden />
          This note’s header needs a fix
        </h2>
        {draft === null && (
          <p className="mt-2">
            You can read and copy the text below. Fix the YAML header to edit the note.
          </p>
        )}
        {draft !== null && (
          <>
            <label className="mt-3 block font-medium" htmlFor="yaml-header">
              YAML header
            </label>
            <textarea
              id="yaml-header"
              aria-describedby="header-hint"
              className="bg-paper border-edge focus:outline-accent mt-1 w-full rounded-lg border p-3 font-mono text-sm"
              rows={Math.min(12, Math.max(3, recovery.header.split('\n').length))}
              spellCheck={false}
              value={draft}
              readOnly={saving}
              onChange={(event) => {
                setDraft(event.target.value);
                setError('');
              }}
            />
            <p id="header-hint" role="status">
              {error || recovery.hint}
            </p>
            <p className="mt-2">We’ll back up the original in the vault’s trash.</p>
          </>
        )}
        {changed && (
          <p className="mt-3 font-medium" role="alert">
            The file changed elsewhere. Copy your edits before reloading.
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-4">
          {draft === null ? (
            <button
              type="button"
              className="bg-ink text-paper rounded-lg px-3 py-2 font-medium"
              onClick={() => setDraft(original)}
            >
              Edit header
            </button>
          ) : (
            <button
              type="button"
              className="bg-ink text-paper rounded-lg px-3 py-2 font-medium disabled:opacity-50"
              disabled={saving || changed || draft === original}
              onClick={save}
            >
              Save header
            </button>
          )}
          {draft !== null && !changed ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setError('');
              }}
            >
              Cancel
            </button>
          ) : (
            <button type="button" disabled={saving} onClick={onReload}>
              Reload from disk
            </button>
          )}
        </div>
      </section>
      <div className="select-text whitespace-pre-wrap wrap-anywhere leading-relaxed">
        {recovery.body}
      </div>
    </article>
  );
}
