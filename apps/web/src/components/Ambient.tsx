import { useReveal } from '../lib/useReveal';

/**
 * Ambient capture & recall (E13). The headline capability of 0.2.0 and the answer to the question the
 * rest of the page raises: "so I still have to remember to tell the agent?" — no.
 *
 * Structured as the three lifecycle moments a hook fires at, because that is the actual mental model
 * the owner needs, and it is honest about which half works on which client.
 */
const MOMENTS = [
  {
    step: '01',
    when: 'A session starts',
    what: 'Your RULES.md is handed to the agent as policy — before its first write, not after.',
  },
  {
    step: '02',
    when: 'You type a prompt',
    what: 'The vault is searched with terms from what you asked, and matching notes are slipped into context.',
  },
  {
    step: '03',
    when: 'The agent finishes',
    what: 'If the session actually did something, it files what it learned. Sessions that changed nothing are left alone.',
  },
] as const;

export function Ambient() {
  const { ref, visible } = useReveal<HTMLElement>();

  return (
    <section
      id="ambient"
      ref={ref}
      className="relative overflow-hidden border-t border-edge bg-surface/40 px-5 py-16 sm:px-8 sm:py-24"
    >
      <div
        className="pointer-events-none absolute -right-32 top-10 h-96 w-96 rounded-full bg-accent/[0.08] blur-3xl"
        aria-hidden="true"
      />

      <div className="relative mx-auto max-w-6xl">
        <div className="grid items-start gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16">
          <div className={`reveal ${visible ? 'is-visible' : ''}`}>
            <p className="text-sm font-medium text-accent">New in 0.2.0</p>
            <h2 className="mt-3 max-w-xl font-serif text-[1.85rem] font-semibold leading-[1.12] text-ink sm:text-[2.6rem]">
              Stop telling it to <em className="italic text-accent">remember.</em>
            </h2>
            <p className="mt-5 max-w-lg text-base leading-relaxed text-muted sm:text-lg">
              Wire the hooks into your agent client once. After that the vault reads itself into
              every session and writes itself back out — without you mentioning it.
            </p>

            <ol className="mt-10 space-y-0">
              {MOMENTS.map((moment) => (
                <li
                  key={moment.step}
                  className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 border-t border-edge py-5 last:border-b"
                >
                  <span className="font-mono text-xs leading-6 text-faint">{moment.step}</span>
                  <div>
                    <h3 className="font-serif-sm text-lg font-semibold text-ink">{moment.when}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{moment.what}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div
            className={`reveal ${visible ? 'is-visible' : ''}`}
            style={{ transitionDelay: '90ms' }}
          >
            <Terminal />

            <p className="mt-5 text-sm leading-relaxed text-muted">
              <span className="text-ink">Your rules are the only dial.</span> What gets captured,
              where it goes, and what must never be captured all live in{' '}
              <code className="text-ink">RULES.md</code>, read fresh on every hook — edit it and the
              next session behaves differently. No settings screen, no second config.
            </p>

            <ClientSupport />
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Support differs per client *and per half*, so it is published that way rather than as one "supported"
 * badge. Saying plainly that Cursor cannot do recall is worth more than a row of green ticks: a hook
 * that looks installed and never steers is the failure mode people cannot debug.
 */
const CLIENTS = [
  { name: 'Claude Code', capture: true, recall: true, note: null },
  { name: 'Cursor', capture: true, recall: false, note: 'injection unreliable' },
  { name: 'Codex', capture: true, recall: false, note: 'wire by hand' },
] as const;

function ClientSupport() {
  return (
    <div className="mt-6 rounded-xl border border-edge bg-raised/60 px-5 py-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 pb-2 text-xs text-faint">
        <span>Client</span>
        <span className="w-16 text-right">Capture</span>
        <span className="w-16 text-right">Recall</span>
      </div>
      {CLIENTS.map((client) => (
        <div
          key={client.name}
          className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 border-t border-edge py-2.5"
        >
          <span className="min-w-0 text-sm text-ink">
            {client.name}
            {client.note ? <span className="ml-2 text-xs text-faint">{client.note}</span> : null}
          </span>
          <span className="w-16 text-right">
            <Mark on={client.capture} />
          </span>
          <span className="w-16 text-right">
            <Mark on={client.recall} />
          </span>
        </div>
      ))}
    </div>
  );
}

function Mark({ on }: { on: boolean }) {
  return on ? (
    <svg
      className="inline-block text-accent"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label="Supported"
    >
      <path d="M20 6L9 17l-5-5" />
    </svg>
  ) : (
    <span
      className="inline-block h-px w-3 bg-faint align-middle"
      role="img"
      aria-label="Not supported"
    />
  );
}

/**
 * A terminal rather than a screenshot: the install really is one line, and showing it in mono makes
 * the "this is just files and a CLI" claim without another product shot.
 */
function Terminal() {
  return (
    <div className="overflow-hidden rounded-xl border border-edge bg-raised shadow-sm">
      <div className="flex items-center gap-2 border-b border-edge px-4 py-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-faint/50" aria-hidden="true" />
        <span className="h-2.5 w-2.5 rounded-full bg-faint/35" aria-hidden="true" />
        <span className="h-2.5 w-2.5 rounded-full bg-faint/25" aria-hidden="true" />
        <span className="ml-2 font-mono text-xs text-faint">brain-hook</span>
      </div>
      <div className="overflow-x-auto px-4 py-4 sm:px-5 sm:py-5">
        <pre className="font-mono text-[0.8rem] leading-relaxed text-ink">
          <code>
            <span className="select-none text-accent">$ </span>
            brain-hook install --client claude-code
            {'\n\n'}
            <span className="text-muted">
              claude-code: adding 3 hooks to ~/.claude/settings.json
            </span>
            {'\n'}
            <span className="text-muted"> + SessionStart → brain-hook session-start</span>
            {'\n'}
            <span className="text-muted"> + UserPromptSubmit → brain-hook user-prompt</span>
            {'\n'}
            <span className="text-muted"> + Stop → brain-hook stop</span>
            {'\n'}
            <span className="text-muted"> Hooks load at session start — restart the client.</span>
          </code>
        </pre>
      </div>
    </div>
  );
}
