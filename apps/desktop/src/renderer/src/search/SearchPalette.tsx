/**
 * ⌘K command palette (E4) — type to full-text search the vault, arrow/enter to open a note. Results
 * come from the derived index in core via `window.vault.search`; this component is a thin, keyboard-
 * first shell (open handling lives in the workspace). Snippets arrive with matched terms wrapped in
 * private-use markers from the core index and are rendered highlighted.
 */

import type { SearchHit } from '@brain/core';
import { noteDisplayName, SNIPPET_CLOSE, SNIPPET_OPEN } from '@brain/core/paths';
import { FileText, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AppleSummary, useAppleStatus } from './AppleSummary';

const DEBOUNCE_MS = 90;
const SEMANTIC_DELAY_MS = 220;

// Core wraps matched terms in the private-use snippet markers; split on them to highlight runs.
const SNIPPET_SPLIT = new RegExp(`${SNIPPET_OPEN}(.*?)${SNIPPET_CLOSE}`, 'g');

/** Split an FTS snippet on the match markers into highlighted / plain runs. */
function renderSnippet(snippet: string) {
  const parts = snippet.split(SNIPPET_SPLIT);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: positional snippet runs
      <mark key={i} className="bg-accent/20 text-ink rounded-sm px-0.5">
        {part}
      </mark>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: positional snippet runs
      <span key={i}>{part}</span>
    ),
  );
}

/** The folder a note lives in, for context under its title (empty at the vault root). */
function folderOf(path: string): string {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  return dir;
}

export function SearchPalette({
  onClose,
  onOpenNote,
}: {
  onClose: () => void;
  onOpenNote: (path: string) => void;
}) {
  const apple = useAppleStatus();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const [phase, setPhase] = useState<'waiting' | 'meaning' | 'done' | 'error'>('done');
  const navigating = useRef(false);

  // Return keyword hits first. Once the user starts navigating, late results must never
  // change which note Enter opens. Also ignore outdated replies after typing or closing.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || navigating.current) return;
    let cancelled = false;
    let semanticTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(async () => {
      try {
        const result = await window.vault.keywordSearch(trimmed);
        if (cancelled || navigating.current) return;
        setHits(result.hits);
        setPhase(result.semantic ? 'meaning' : 'done');
        if (result.semantic) {
          semanticTimer = setTimeout(async () => {
            if (navigating.current) return;
            try {
              const ranked = await window.vault.search(trimmed);
              if (!cancelled && !navigating.current) setHits(ranked);
            } catch {
              // The keyword results remain usable if the provider disconnects.
            } finally {
              if (!cancelled) setPhase('done');
            }
          }, SEMANTIC_DELAY_MS);
        }
      } catch {
        if (!cancelled) setPhase('error');
      }
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearTimeout(semanticTimer);
    };
  }, [query]);

  // An initial scan can finish after the first search. Only retry empty results and
  // never issue a second paid embedding request because a file changed.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || hits.length || phase !== 'done') return;
    let cancelled = false;
    const unsubscribe = window.vault.onIndexUpdated(async () => {
      try {
        const result = await window.vault.keywordSearch(trimmed);
        if (!cancelled && !navigating.current) setHits(result.hits);
      } catch {
        if (!cancelled) setPhase('error');
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [query, hits.length, phase]);

  function navigate(index: number) {
    if (!hits.length) return;
    navigating.current = true;
    setPhase('done');
    setActive(Math.max(0, Math.min(index, hits.length - 1)));
  }

  // Focus the input on open; restore focus to whatever was focused (the trigger) on close.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => previouslyFocused?.focus?.();
  }, []);

  function choose(hit: SearchHit | undefined) {
    if (!hit) return;
    onOpenNote(hit.path);
    onClose();
  }

  // Keep Tab focus inside the modal (a bare aria-modal doesn't trap focus on its own).
  function trapFocus(e: React.KeyboardEvent) {
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'input, button, [href], [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable || focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeEl = document.activeElement;
    if (e.shiftKey && activeEl === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && activeEl === last) {
      e.preventDefault();
      first?.focus();
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Tab') {
      trapFocus(e);
    } else if (e.target !== inputRef.current || e.nativeEvent.isComposing) return;
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      navigate(active + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      navigate(active - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(hits[active]);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[14vh]">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: click-catcher backdrop */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc handled on the input below */}
      <div className="absolute inset-0 bg-black/25" onClick={onClose} />
      <div
        ref={dialogRef}
        className="border-edge bg-raised animate-pop relative flex max-h-[80vh] w-full max-w-xl flex-col overflow-y-auto rounded-xl border shadow-md"
        onKeyDown={onKeyDown}
        role="dialog"
        aria-modal="true"
        aria-label="Search notes"
        data-testid="search-palette"
      >
        <div className="border-edge flex items-center gap-2.5 border-b px-4 py-3">
          <Search size={16} className="text-faint shrink-0" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              navigating.current = false;
              setQuery(e.target.value);
              setHits([]);
              setActive(0);
              setPhase('waiting');
            }}
            placeholder="Search your notes…"
            aria-label="Search notes"
            data-testid="search-input"
            className="text-ink placeholder:text-faint w-full border-none bg-transparent text-base outline-none"
          />
          <kbd className="text-faint border-edge rounded border px-1.5 py-0.5 text-[10px] font-sans">
            Esc
          </kbd>
        </div>

        {apple === 'available' && phase === 'done' && hits.length > 0 && (
          <AppleSummary key={query} hits={hits} select={choose} />
        )}
        {query.trim() && (
          <ul className="max-h-[52vh] overflow-y-auto py-1" data-testid="search-results">
            {hits.length === 0 ? (
              <li className="text-muted px-4 py-6 text-center text-sm">
                <span role="status">
                  {phase === 'waiting'
                    ? 'Searching…'
                    : phase === 'meaning'
                      ? 'Checking for related notes…'
                      : phase === 'error'
                        ? 'Search unavailable. Please try again.'
                        : `No notes match “${query.trim()}”.`}
                </span>
              </li>
            ) : (
              hits.map((hit, i) => {
                const folder = folderOf(hit.path);
                return (
                  <li key={hit.path}>
                    <button
                      type="button"
                      onClick={() => choose(hit)}
                      onMouseMove={() => navigate(i)}
                      aria-current={i === active}
                      className={`flex w-full flex-col items-start gap-0.5 px-4 py-2 text-left ${
                        i === active ? 'bg-accent/10' : ''
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <FileText
                          size={14}
                          strokeWidth={1.75}
                          className={i === active ? 'text-accent' : 'text-faint'}
                          aria-hidden
                        />
                        <span className="text-ink truncate font-medium">
                          {hit.title || noteDisplayName(hit.path)}
                        </span>
                        {folder && <span className="text-faint truncate text-xs">· {folder}</span>}
                        {(hit.matched === 'semantic' || hit.matched === 'both') && (
                          <span
                            className="bg-accent/10 text-accent ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                            title="Cosine similarity. Higher scores mean the text is closer in meaning. This isn’t a probability."
                          >
                            Similarity {hit.similarity?.toFixed(2)}
                          </span>
                        )}
                      </span>
                      {hit.snippet && (
                        <span className="text-muted line-clamp-2 pl-6 text-xs leading-relaxed">
                          {renderSnippet(hit.snippet)}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
