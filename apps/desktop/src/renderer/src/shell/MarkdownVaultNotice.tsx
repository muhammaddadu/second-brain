/**
 * The one-time notice a Markdown-powered vault shows on first open (ADR 0013, ux/index.md § First
 * run). Markdown's constraint is **structural** — the app re-renders the whole document through a
 * lossy converter on every save — so it is disclosed once, up front, rather than warned about on
 * every write (the per-save "detect and warn" machinery ADR 0001 rejected).
 *
 * Dismissal is per-vault UI state, so it lives in localStorage — never in the vault (AGENTS.md: UI
 * state is renderer-only and never vault truth).
 */
import { FileText, X } from 'lucide-react';
import { useState } from 'react';
import type { VaultInfo } from '../../../shared/ipc';

const DISMISS_KEY_PREFIX = 'brain:md-notice-dismissed:';

function dismissKey(root: string): string {
  return `${DISMISS_KEY_PREFIX}${root}`;
}

function alreadyDismissed(root: string): boolean {
  try {
    return localStorage.getItem(dismissKey(root)) === '1';
  } catch {
    return false; // private mode / storage disabled — show it, don't crash
  }
}

export function MarkdownVaultNotice({ info }: { info: VaultInfo }) {
  const [dismissed, setDismissed] = useState(() => alreadyDismissed(info.root));

  if (info.defaultFormat !== 'markdown' || dismissed) return null;

  function dismiss(): void {
    try {
      localStorage.setItem(dismissKey(info.root), '1');
    } catch {
      // Non-fatal: it just means the notice may appear again next launch.
    }
    setDismissed(true);
  }

  return (
    <div
      role="status"
      data-testid="markdown-vault-notice"
      className="border-edge bg-raised animate-pop fixed right-4 bottom-4 z-50 flex max-w-sm items-start gap-3 rounded-xl border px-4 py-3 shadow-md"
    >
      <FileText size={16} className="text-accent mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0">
        <p className="text-ink text-sm font-medium">This vault stores notes as Markdown</p>
        <p className="text-muted mt-1 text-xs leading-relaxed">
          Your notes stay plain <code>.md</code> files you can edit anywhere. In exchange, saving
          re-renders a note through Markdown, so formatting it can’t express is normalized — nesting
          under a paragraph, unusual styling. Text, tags, links, and diagrams are unaffected.
        </p>
      </div>
      <button
        type="button"
        onClick={dismiss}
        title="Got it"
        aria-label="Dismiss"
        className="text-faint hover:text-ink shrink-0"
      >
        <X size={15} />
      </button>
    </div>
  );
}
