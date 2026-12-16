import type { SearchHit } from '@brain/core';
import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AppleStatus } from '../../../shared/ipc';

export function useAppleStatus() {
  const [status, setStatus] = useState<AppleStatus>('unsupported');
  useEffect(() => {
    void window.vault.appleStatus().then(setStatus).catch(console.error);
  }, []);
  return status;
}

export function AppleSummary({
  hits,
  select,
}: {
  hits: SearchHit[];
  select: (hit: SearchHit) => void;
}) {
  const [summary, setSummary] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  async function ask() {
    setWaiting(true);
    const result = await window.vault.summarise(hits.slice(0, 3)).catch(() => null);
    setSummary(
      result ||
        'Apple Intelligence couldn’t summarise these excerpts. You can still open the notes below.',
    );
    setWaiting(false);
  }
  return (
    <div className="border-edge border-b px-4 py-3 text-sm text-ink">
      {summary ? (
        <div role="status">
          <p className="text-xs text-muted">Apple Intelligence · Check the sources for details</p>
          <p className="my-2">{summary}</p>
          <div className="flex flex-wrap gap-3">
            {hits.slice(0, 3).map((h, i) => (
              <button
                type="button"
                className="max-w-full truncate text-accent underline"
                key={h.path}
                onClick={() => select(h)}
              >
                [{i + 1}] {h.title}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <button
          className="flex gap-2 items-center"
          type="button"
          disabled={waiting}
          onClick={() => void ask()}
        >
          <Sparkles size={15} aria-hidden />
          {waiting
            ? 'Summarising on this Mac…'
            : `Summarise ${hits.length === 1 ? 'this excerpt' : `the first ${Math.min(3, hits.length)} excerpts`} with Apple Intelligence`}
        </button>
      )}
    </div>
  );
}
