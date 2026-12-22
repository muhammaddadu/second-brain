import type { Connection, ContextClient, MatchMode } from '@brain/core/hook-install';
import { useEffect, useState } from 'react';

const names: Record<ContextClient, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  gemini: 'Gemini CLI',
};
const choices: { id: MatchMode; label: string }[] = [
  { id: 'rules', label: 'Rules only' },
  { id: 'all', label: 'Rules + all key terms' },
  { id: 'most', label: 'Rules + at least 75%' },
  { id: 'half', label: 'Rules + at least 50%' },
];

function AgentRow({ initial }: { initial: Connection }) {
  const [connection, setConnection] = useState(initial);
  const [mode, setMode] = useState<MatchMode>(initial.mode ?? 'rules');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { client, problem, path } = connection;
  const name = names[client];
  async function apply(next: MatchMode | null) {
    setBusy(true);
    setFailed(false);
    try {
      const result = await window.vault.configureContext(client, next);
      setConnection(result);
      setMode(result.mode ?? 'rules');
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const changed = mode !== connection.mode;
  return (
    <div className="border-edge border-t py-3" data-testid={`context-${client}`}>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="mr-auto text-sm">{name}</strong>
        {!problem && (
          <>
            <select
              className="border-edge bg-paper rounded-md border px-2 py-1.5 text-xs"
              aria-label={`What to share with ${name}`}
              value={mode}
              disabled={busy}
              onChange={(e) => {
                const item = choices.find((c) => c.id === e.target.value);
                if (item) setMode(item.id);
              }}
            >
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            {changed && (
              <button
                type="button"
                disabled={busy}
                className="bg-accent text-accent-ink rounded-md px-3 py-1.5 text-xs font-medium"
                onClick={() => void apply(mode)}
              >
                {connection.mode ? 'Save' : 'Connect'}
              </button>
            )}
            {connection.mode && (
              <button
                type="button"
                disabled={busy}
                className="border-edge rounded-md border px-2 py-1.5 text-xs"
                onClick={() => void apply(null)}
              >
                Disconnect
              </button>
            )}
          </>
        )}
      </div>
      <div className="mt-1.5 break-all text-xs text-ink/65">{path}</div>
      {mode !== 'rules' && !problem && (
        <p className="mt-1.5 text-xs leading-relaxed">
          We’ll check up to four key terms. At least two must match if there’s more than one. {name}{' '}
          may send matching excerpts to its AI provider.
        </p>
      )}
      <div role="status" className="text-ink/80 text-xs mt-1">
        {problem ||
          (failed
            ? 'Couldn’t save. Please try again.'
            : connection.mode &&
              (client === 'codex'
                ? 'Configured. Review and trust the hooks in Codex, then start a new chat.'
                : 'Configured. Restart the agent and start a new chat.'))}
      </div>
    </div>
  );
}
export function AgentConnections() {
  const [connections, setConnections] = useState<Connection[]>([]);
  useEffect(() => {
    void window.vault.connections().then(setConnections).catch(console.error);
  }, []);
  if (!connections.length) return null;
  return (
    <div className="border-edge bg-raised rounded-xl border px-4 pt-4 mb-3">
      <h3 className="font-semibold text-sm">Share your rules with coding agents</h3>
      <p className="text-ink/75 text-xs leading-relaxed my-2">
        Each new session gets this vault’s saved rules, even in other projects. Your agent may send
        them to its AI provider. Matching modes share up to four excerpts per prompt from vault
        notes and approved lessons for the current project. Rules only leaves out both.
      </p>
      {connections.map((c) => (
        <AgentRow key={c.client} initial={c} />
      ))}
    </div>
  );
}
