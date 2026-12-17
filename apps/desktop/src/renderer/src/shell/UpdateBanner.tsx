/**
 * A quiet toast shown when auto-update has downloaded a newer version. The owner restarts on their
 * own terms (no surprise relaunch) — or dismisses and it installs on next quit. Only ever appears
 * in packaged builds, where the updater runs.
 */
import { Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { UpdateStatus } from '../../../shared/ipc';

export function UpdateBanner() {
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' });
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    return window.vault.onUpdateStatus((s) => {
      setStatus(s);
      setDismissed(false);
    });
  }, []);

  // Give macOS time to finish an unattended install before showing approval guidance.
  const [showHelp, setShowHelp] = useState(false);
  useEffect(() => {
    setShowHelp(false);
    if (status.state !== 'preparing') return;
    const delay = setTimeout(() => setShowHelp(true), 10_000);
    return () => clearTimeout(delay);
  }, [status]);

  if (dismissed || (status.state !== 'ready' && !(status.state === 'preparing' && showHelp))) {
    return null;
  }

  return (
    <div
      role="status"
      data-testid="update-banner"
      className="border-edge bg-raised animate-pop fixed right-4 top-14 z-50 flex max-w-md items-center gap-3 rounded-xl border px-4 py-3 shadow-md"
    >
      <Sparkles size={16} className="text-accent shrink-0" aria-hidden />
      <span className="text-ink text-sm">
        {status.state === 'ready'
          ? `Version ${status.version} is ready.`
          : 'Preparing an update. If macOS asks for approval, follow the prompt.'}
      </span>
      {status.state === 'ready' && (
        <button
          type="button"
          onClick={() => void window.vault.installUpdate()}
          className="bg-accent text-accent-ink rounded-lg px-3 py-1.5 text-xs font-medium"
        >
          Restart to update
        </button>
      )}
      <button
        type="button"
        onClick={() => setDismissed(true)}
        title="Later"
        aria-label="Dismiss"
        className="text-faint hover:text-ink shrink-0"
      >
        <X size={15} />
      </button>
    </div>
  );
}
