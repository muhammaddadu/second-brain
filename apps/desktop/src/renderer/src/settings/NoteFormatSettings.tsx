/**
 * Note-format settings for the open vault (ADR 0013): which format **new** notes get, and a
 * both-ways whole-vault conversion. Format is per-file, so changing the default never touches
 * existing notes — converting is the separate, explicit action, and it states its fidelity
 * consequence before it runs (originals go to trash, so it's recoverable).
 */
import type { NoteFormatId } from '@brain/core/paths';
import { FileJson, FileText, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ConvertStatus, VaultInfo } from '../../../shared/ipc';

const FORMATS: { id: NoteFormatId; label: string; blurb: string; Icon: typeof FileText }[] = [
  {
    id: 'json',
    label: 'Rich (JSON)',
    blurb: 'Exact editor fidelity — nothing is reformatted on save.',
    Icon: FileJson,
  },
  {
    id: 'markdown',
    label: 'Markdown',
    blurb: 'Plain .md files you can edit and diff anywhere.',
    Icon: FileText,
  },
];

/** What the owner is told before a conversion runs, per direction. */
function conversionWarning(to: NoteFormatId): string {
  return to === 'markdown'
    ? 'Every note becomes a .md file with YAML frontmatter. Formatting Markdown cannot express — nesting under a paragraph, unusual styling — is normalized. Text, tags, links, and diagrams are preserved. Originals go to trash.'
    : 'Every note becomes a .note.json envelope. Nothing is lost in this direction. Originals go to trash.';
}

export function NoteFormatSettings({
  info,
  onVaultChange,
}: {
  info: VaultInfo;
  onVaultChange: (info: VaultInfo) => void;
}) {
  const [pending, setPending] = useState<NoteFormatId | null>(null);
  const [confirming, setConfirming] = useState<NoteFormatId | null>(null);
  const [progress, setProgress] = useState<ConvertStatus | null>(null);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => window.vault.onConvertStatus(setProgress), []);

  async function setDefault(format: NoteFormatId): Promise<void> {
    if (format === info.defaultFormat) return;
    setPending(format);
    try {
      onVaultChange(await window.vault.setDefaultFormat(format));
      setResult(null);
    } catch (error) {
      console.error(error);
    } finally {
      setPending(null);
    }
  }

  async function convert(format: NoteFormatId): Promise<void> {
    setConfirming(null);
    setPending(format);
    setResult(null);
    try {
      const outcome = await window.vault.convertVault(format);
      onVaultChange(outcome.info);
      setResult(
        outcome.failed.length > 0
          ? `Converted ${outcome.converted}, ${outcome.failed.length} failed (see the notes listed below).`
          : `Converted ${outcome.converted} note${outcome.converted === 1 ? '' : 's'} to ${format}.`,
      );
    } catch (error) {
      setResult(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(null);
      setProgress(null);
    }
  }

  const other = FORMATS.find((f) => f.id !== info.defaultFormat);

  return (
    <section className="mt-10" data-testid="note-format-settings">
      <h2 className="text-faint mb-3 text-xs font-medium tracking-wide uppercase">Note format</h2>

      <div className="border-edge flex items-center justify-between border-b py-4">
        <div className="min-w-0 pr-6">
          <div className="text-ink text-sm font-medium">New notes</div>
          <div className="text-muted text-xs">
            {FORMATS.find((f) => f.id === info.defaultFormat)?.blurb} Existing notes keep their own
            format until converted.
          </div>
        </div>
        <div className="border-edge bg-surface flex shrink-0 gap-1 rounded-lg border p-1">
          {FORMATS.map(({ id, label, Icon }) => {
            const active = info.defaultFormat === id;
            return (
              <button
                key={id}
                type="button"
                disabled={pending !== null}
                onClick={() => void setDefault(id)}
                data-testid={`default-format-${id}`}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs disabled:opacity-60 ${
                  active ? 'bg-raised text-ink shadow-sm' : 'text-muted hover:text-ink'
                }`}
              >
                <Icon size={14} strokeWidth={1.75} />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {other && (
        <div className="py-4">
          <div className="flex items-center justify-between gap-6">
            <div className="min-w-0">
              <div className="text-ink text-sm font-medium">Convert this vault</div>
              <div className="text-muted text-xs">
                Rewrite every note as {other.label}. Recoverable — originals go to trash.
              </div>
            </div>
            <button
              type="button"
              disabled={pending !== null}
              onClick={() => setConfirming(other.id)}
              data-testid="convert-vault"
              className="border-edge hover:border-accent/50 shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-60"
            >
              Convert to {other.label}…
            </button>
          </div>

          {confirming && (
            <div className="border-edge bg-surface mt-3 rounded-lg border p-3">
              <p className="text-muted text-xs leading-relaxed">{conversionWarning(confirming)}</p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => void convert(confirming)}
                  data-testid="convert-vault-confirm"
                  className="bg-accent text-accent-ink rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  Convert
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(null)}
                  className="text-muted hover:text-ink px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {pending && progress && (
            <p className="text-muted mt-3 flex items-center gap-2 text-xs">
              <Loader2 size={13} className="animate-spin" aria-hidden />
              Converting {progress.done} of {progress.total}…
            </p>
          )}

          {result && (
            <p className="text-muted mt-3 text-xs" data-testid="convert-result">
              {result}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
