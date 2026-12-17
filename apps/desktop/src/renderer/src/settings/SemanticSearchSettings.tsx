/**
 * Semantic-search provider configuration (ADR 0008). Compact guided flow: toggle on → pick a
 * provider (local-first) → configure only that provider → test → manage the
 * index. Provider metadata is data-driven, so adding a provider is a table entry + a config panel.
 */
import type {
  DiscoveredProvider,
  EmbeddingSettings,
  ProviderConfig,
  ProviderKind,
  TestResult,
} from '@brain/core';
import { BUILTIN_EMBEDDING_MODEL, LOCAL_MODELS } from '@brain/core/local-models';
import { Check, Download, Loader2, LockKeyhole, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { IndexStats } from '../../../shared/ipc';
import { useAppleStatus } from '../search/AppleSummary';

interface ProviderMeta {
  kind: ProviderKind;
  name: string;
  blurb: string;
}
const PROVIDERS: ProviderMeta[] = [
  { kind: 'builtin', name: 'Built-in', blurb: 'Runs offline. Your notes stay on this device.' },
  {
    kind: 'ollama',
    name: 'Ollama',
    blurb: 'Connect to Ollama. Try qwen3-embedding:4b for technical notes on a faster Mac.',
  },
  { kind: 'lmstudio', name: 'LM Studio', blurb: 'Use an embedding model served by LM Studio.' },
  { kind: 'openai', name: 'OpenAI', blurb: 'Sends note text to OpenAI. Usage may incur charges.' },
  {
    kind: 'bedrock',
    name: 'AWS Bedrock',
    blurb: 'Sends note text to AWS. Usage may incur charges.',
  },
  {
    kind: 'openai-compatible',
    name: 'Custom',
    blurb: 'Sends note text to the endpoint you configure.',
  },
];

export function SemanticSearchSettings({
  embedding,
  background,
  onBackground,
  onChange,
}: {
  embedding: EmbeddingSettings;
  background: boolean;
  onBackground: (enabled: boolean) => void;
  onChange: (next: EmbeddingSettings) => void;
}) {
  const apple = useAppleStatus();
  const [scan, setScan] = useState<DiscoveredProvider[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [test, setTest] = useState<{ loading: boolean; result: TestResult | null }>({
    loading: false,
    result: null,
  });
  const [stats, setStats] = useState<IndexStats | null>(null);
  const [secretSet, setSecretSet] = useState(false);
  const [keychainOk, setKeychainOk] = useState(true);
  const [builtinReady, setBuiltinReady] = useState<boolean | null>(null);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);

  const active = embedding.kind;
  const meta = PROVIDERS.find((p) => p.kind === active);
  const [downloadError, setDownloadError] = useState(false);
  const localModel = embedding.configs.builtin?.model || BUILTIN_EMBEDDING_MODEL;
  const config: ProviderConfig = embedding.configs[active] ?? { kind: active };

  const refreshStats = useCallback(() => {
    window.vault.indexStats().then(setStats).catch(console.error);
  }, []);

  const refreshBuiltinReady = useCallback(() => {
    window.vault
      .builtinModelReady()
      .then(setBuiltinReady)
      .catch(() => setBuiltinReady(false));
  }, []);

  useEffect(() => {
    if (!embedding.enabled) return;
    refreshStats();
    const unsubscribe = window.vault.onIndexUpdated(refreshStats);
    const stopStatus = window.vault.onIndexStatus((s) => {
      if (s.state !== 'downloading') refreshStats();
      if (s.state === 'downloading') {
        setDownloadPct(s.done);
      } else {
        setDownloadPct(null);
        if (s.state === 'idle') refreshBuiltinReady(); // download may have just finished
      }
    });
    return () => {
      unsubscribe();
      stopStatus();
    };
  }, [embedding.enabled, refreshStats, refreshBuiltinReady]);

  useEffect(() => {
    window.vault
      .hasEmbeddingSecret(active)
      .then(setSecretSet)
      .catch(() => setSecretSet(false));
    setTest({ loading: false, result: null });
    setDownloadError(false);
    refreshStats();
    if (active === 'builtin' && localModel) refreshBuiltinReady();
    else setBuiltinReady(null);
  }, [active, refreshBuiltinReady, refreshStats, localModel]);

  function setConfig(patch: Partial<ProviderConfig>) {
    onChange({
      ...embedding,
      configs: { ...embedding.configs, [active]: { ...config, kind: active, ...patch } },
    });
  }

  async function runScan() {
    setScanning(true);
    try {
      const found = await window.vault.scanProviders();
      setScan(found);
      const next: Record<string, string[]> = {};
      for (const p of found) if (p.models.length) next[p.kind] = p.models;
      setModels((m) => ({ ...m, ...next }));
    } finally {
      setScanning(false);
    }
  }

  async function refreshModels() {
    const list = await window.vault.listModels(active);
    setModels((m) => ({ ...m, [active]: list }));
  }

  async function runTest() {
    setTest({ loading: true, result: null });
    setTest({ loading: false, result: await window.vault.testProvider() });
    refreshStats();
  }

  async function saveSecret(fields: {
    apiKey?: string;
    awsAccessKeyId?: string;
    awsSecretAccessKey?: string;
  }) {
    try {
      await window.vault.setEmbeddingSecret(active, fields);
      setSecretSet(await window.vault.hasEmbeddingSecret(active));
      setKeychainOk(true);
    } catch {
      setKeychainOk(false);
    }
  }

  const locked = downloadPct !== null;
  const externalRuntime = active === 'ollama' || active === 'lmstudio';
  const detected = scan?.find((p) => p.kind === active);
  return (
    <section className="mt-9 text-ink" aria-labelledby="semantic-heading">
      <label className="flex cursor-pointer items-center justify-between gap-4">
        <span>
          <span id="semantic-heading" className="block font-serif text-xl font-semibold">
            Semantic search
          </span>
          <span className="text-ink/75 mt-1 block text-sm">
            Find related notes even when the words differ.
          </span>
        </span>
        <input
          type="checkbox"
          data-testid="semantic-toggle"
          checked={embedding.enabled}
          onChange={(e) => onChange({ ...embedding, enabled: e.target.checked })}
          className="appearance-none cursor-pointer bg-ink/30 checked:bg-accent relative h-6 w-11 shrink-0 rounded-full transition-colors after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow-sm after:transition-transform checked:after:translate-x-5 focus-visible:outline-2 focus-visible:outline-offset-4"
        />
      </label>
      {embedding.enabled && (
        <div className="bg-raised border-edge mt-4 overflow-hidden rounded-xl border">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <label htmlFor="search-provider" className="text-sm font-medium">
              Provider
            </label>
            <select
              id="search-provider"
              data-testid="search-provider"
              disabled={locked}
              className="text-ink border-edge bg-paper rounded-lg border px-3 py-2 text-sm font-medium"
              value={active}
              onChange={(e) => {
                const provider = PROVIDERS.find((p) => p.kind === e.target.value);
                if (provider) onChange({ ...embedding, kind: provider.kind });
              }}
            >
              <optgroup label="On this device">
                {PROVIDERS.slice(0, 3).map((p) => (
                  <option key={p.kind} value={p.kind}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Cloud or custom endpoint">
                {PROVIDERS.slice(3).map((p) => (
                  <option key={p.kind} value={p.kind}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          {active === 'builtin' ? (
            <>
              <fieldset disabled={locked} className="border-edge divide-edge divide-y border-y">
                <legend className="sr-only">On-device model</legend>
                {LOCAL_MODELS.map((model) => (
                  <label
                    key={model.id}
                    className={`flex cursor-pointer items-center gap-3 px-4 py-3 ${model.id === localModel ? 'bg-accent/8' : 'hover:bg-surface/60'}`}
                  >
                    <input
                      type="radio"
                      name="local-model"
                      value={model.id}
                      checked={model.id === localModel}
                      data-testid={`model-${model.id}`}
                      onChange={() => {
                        setBuiltinReady(null);
                        setConfig({ model: model.id });
                      }}
                      className="appearance-none border border-ink/40 size-4 shrink-0 rounded-full checked:border-[5px] checked:border-accent focus-visible:outline-2 focus-visible:outline-offset-2"
                    />
                    <span className="flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold">
                        {model.name}
                        <span className="text-xs font-normal tabular-nums text-ink/75">
                          {model.correct}/12 correct
                        </span>
                      </span>
                      <span className="text-ink/70 mt-0.5 block text-xs leading-relaxed">
                        {model.detail}
                      </span>
                    </span>
                    <span className="text-ink/70 shrink-0 text-xs tabular-nums">{model.size}</span>
                  </label>
                ))}
              </fieldset>
              <details className="px-4 pt-3 text-xs text-ink/75">
                <summary className="cursor-pointer">How we tested these models</summary>
                <p className="mt-2 leading-relaxed">
                  We asked 12 coding questions and counted how often the right example note came
                  first. We used an M1 Max and English notes. Your results and speed may differ.
                </p>
              </details>
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <span className="text-ink/75 flex items-center gap-2 text-xs">
                  <LockKeyhole size={14} aria-hidden /> {meta?.blurb}
                </span>
                {locked ? (
                  <span
                    role="status"
                    className="flex items-center gap-2 text-sm tabular-nums"
                    data-testid="builtin-downloading"
                  >
                    <Loader2 size={14} className="animate-spin" />
                    Downloading {downloadPct}%
                  </span>
                ) : builtinReady ? (
                  <button
                    type="button"
                    className="text-ink border-edge rounded-lg border px-3 py-2 text-xs font-medium"
                    data-testid="test-connection"
                    onClick={() => void runTest()}
                    disabled={test.loading}
                  >
                    {test.loading ? 'Testing…' : 'Test model'}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="download-model"
                    disabled={builtinReady === null}
                    className="bg-accent text-accent-ink flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-60"
                    onClick={async () => {
                      setDownloadError(false);
                      setDownloadPct(0);
                      try {
                        await window.vault.downloadBuiltinModel();
                      } catch {
                        setDownloadError(true);
                      } finally {
                        setDownloadPct(null);
                        refreshBuiltinReady();
                        refreshStats();
                      }
                    }}
                  >
                    <Download size={15} aria-hidden />
                    {downloadError ? 'Retry download' : 'Download model'}
                  </button>
                )}
              </div>
              <label className="border-edge flex items-center gap-4 border-t px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    Keep search up to date after quitting
                  </span>
                  <span className="text-ink/75 mt-1 block text-xs leading-relaxed">
                    A helper checks changes in your last open vault while plugged in. It uses the
                    downloaded model and stops when you reopen the app or sign out.
                  </span>
                </span>
                <input
                  type="checkbox"
                  data-testid="background-indexing"
                  checked={background}
                  onChange={(e) => onBackground(e.target.checked)}
                  className="accent-accent h-4 w-4 shrink-0"
                />
              </label>
              {downloadError && (
                <p role="alert" className="px-4 pb-3 text-sm">
                  The model could not load. Check your connection and free space. Keyword search is
                  still available.
                </p>
              )}
              {test.result && (
                <p role="status" className="px-4 pb-3 text-sm">
                  {test.result.message}
                </p>
              )}
            </>
          ) : (
            <div className="flex flex-col gap-3 px-4 pb-4">
              <p className="text-ink/75 text-sm">{meta?.blurb}</p>
              {externalRuntime && (
                <div className="flex items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => void runScan()}
                    disabled={scanning}
                    className="border-edge flex items-center gap-1 rounded-md border px-3 py-2"
                  >
                    {scanning ? (
                      <Loader2 className="animate-spin" size={13} />
                    ) : (
                      <Search size={13} />
                    )}{' '}
                    Scan this machine
                  </button>
                  {detected && (detected.status === 'running' ? 'Detected' : 'Not running')}
                </div>
              )}
              <ProviderConfigPanel
                kind={active}
                config={config}
                models={models[active] ?? []}
                secretSet={secretSet}
                keychainOk={keychainOk}
                onConfig={setConfig}
                onRefreshModels={() => void refreshModels()}
                onSaveSecret={saveSecret}
              />
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void runTest()}
                  className="bg-accent text-accent-ink rounded-lg px-3 py-1.5 text-sm"
                  data-testid="test-connection"
                >
                  {test.loading ? 'Testing…' : 'Test connection'}
                </button>
                {test.result && (
                  <span
                    className={`flex items-center gap-1.5 text-xs ${test.result.ok ? 'text-green-700 dark:text-green-400' : 'text-accent'}`}
                  >
                    {test.result.ok && <Check size={13} />}
                    {test.result.message}
                  </span>
                )}
              </div>
            </div>
          )}
          {(active !== 'builtin' || builtinReady) && (
            <IndexControls
              stats={stats}
              onRebuild={async () => {
                await window.vault.rebuildIndex();
                refreshStats();
              }}
              onClear={async () => {
                await window.vault.clearSemanticIndex();
                refreshStats();
              }}
              onPause={async (p) => {
                await window.vault.pauseIndexing(p);
                refreshStats();
              }}
            />
          )}
        </div>
      )}
      {apple !== 'unsupported' && (
        <div className="mt-5 flex flex-col gap-1 text-sm">
          <strong>Apple Intelligence</strong>
          <span className="text-ink/75">
            {apple === 'available'
              ? 'Open Search to summarise the first three excerpts on this Mac.'
              : apple === 'disabled'
                ? 'Turn on Apple Intelligence in System Settings to summarise search results on this Mac.'
                : 'Once your Mac finishes preparing the model, you can summarise excerpts in Search.'}
          </span>
        </div>
      )}
    </section>
  );
}

function Field({
  label,
  value,
  placeholder,
  type = 'text',
  onCommit,
}: {
  label: string;
  value: string;
  placeholder?: string;
  type?: 'text' | 'password';
  onCommit: (value: string) => void;
}) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  return (
    <label className="flex flex-col gap-1">
      {label && <span className="text-muted text-xs font-medium">{label}</span>}
      <input
        type={type}
        aria-label={label || placeholder}
        value={local}
        placeholder={placeholder}
        onChange={(e) => setLocal(e.target.value)}
        onBlur={() => onCommit(local)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="border-edge bg-raised text-ink placeholder:text-faint focus:border-accent/50 rounded-lg border px-3 py-2 text-sm outline-none"
      />
    </label>
  );
}

function ModelField({
  value,
  models,
  onCommit,
  onRefresh,
}: {
  value: string;
  models: string[];
  onCommit: (value: string) => void;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted flex items-center justify-between text-xs font-medium">
        Model
        <button
          type="button"
          onClick={onRefresh}
          className="text-faint hover:text-ink flex items-center gap-1"
        >
          <RefreshCw size={11} /> Refresh
        </button>
      </span>
      {models.length > 0 ? (
        <select
          aria-label="Model"
          value={value}
          onChange={(e) => onCommit(e.target.value)}
          className="border-edge bg-raised text-ink focus:border-accent/50 rounded-lg border px-3 py-2 text-sm outline-none"
        >
          <option value="">Select a model…</option>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      ) : (
        <Field label="" value={value} placeholder="model name" onCommit={onCommit} />
      )}
    </div>
  );
}

function ProviderConfigPanel({
  kind,
  config,
  models,
  secretSet,
  keychainOk,
  onConfig,
  onRefreshModels,
  onSaveSecret,
}: {
  kind: ProviderKind;
  config: ProviderConfig;
  models: string[];
  secretSet: boolean;
  keychainOk: boolean;
  onConfig: (patch: Partial<ProviderConfig>) => void;
  onRefreshModels: () => void;
  onSaveSecret: (fields: {
    apiKey?: string;
    awsAccessKeyId?: string;
    awsSecretAccessKey?: string;
  }) => void;
}) {
  const secretNote = keychainOk ? null : (
    <p className="text-accent text-[11px]">
      Couldn’t save this key. Check your device’s keychain or choose a local model.
    </p>
  );

  if (kind === 'ollama' || kind === 'lmstudio') {
    return (
      <>
        <Field
          label="Endpoint (base URL)"
          value={config.baseUrl ?? ''}
          placeholder={kind === 'ollama' ? 'http://localhost:11434/v1' : 'http://localhost:1234/v1'}
          onCommit={(v) => onConfig({ baseUrl: v })}
        />
        <ModelField
          value={config.model ?? ''}
          models={models}
          onCommit={(v) => onConfig({ model: v })}
          onRefresh={onRefreshModels}
        />
      </>
    );
  }

  if (kind === 'bedrock') {
    return (
      <>
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="AWS region"
            value={config.region ?? ''}
            placeholder="us-east-1"
            onCommit={(v) => onConfig({ region: v })}
          />
          <ModelField
            value={config.model ?? ''}
            models={models}
            onCommit={(v) => onConfig({ model: v })}
            onRefresh={onRefreshModels}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Access key ID (optional)"
            value=""
            placeholder={secretSet ? '•••• stored' : 'uses AWS profile if blank'}
            onCommit={(v) => v.trim() && onSaveSecret({ awsAccessKeyId: v })}
          />
          <Field
            label="Secret key (optional)"
            value=""
            type="password"
            placeholder={secretSet ? '•••• stored' : 'uses AWS profile if blank'}
            onCommit={(v) => v.trim() && onSaveSecret({ awsSecretAccessKey: v })}
          />
        </div>
        {secretNote}
      </>
    );
  }

  // openai / openai-compatible
  return (
    <>
      <Field
        label="Endpoint (base URL)"
        value={config.baseUrl ?? ''}
        placeholder="https://api.openai.com/v1"
        onCommit={(v) => onConfig({ baseUrl: v })}
      />
      <ModelField
        value={config.model ?? ''}
        models={models}
        onCommit={(v) => onConfig({ model: v })}
        onRefresh={onRefreshModels}
      />
      <Field
        label={`API key${kind === 'openai-compatible' ? ' (optional)' : ''}`}
        value=""
        type="password"
        placeholder={secretSet ? '•••• stored (leave blank to keep)' : 'sk-…'}
        onCommit={(v) => v.trim() && onSaveSecret({ apiKey: v })}
      />
      {keychainOk && (
        <p className="text-faint text-[11px]">
          Keys are encrypted in your OS keychain, never in the vault.
        </p>
      )}
      {secretNote}
    </>
  );
}

function IndexControls({
  stats,
  onRebuild,
  onClear,
  onPause,
}: {
  stats: IndexStats | null;
  onRebuild: () => void;
  onClear: () => void;
  onPause: (paused: boolean) => void;
}) {
  if (!stats?.model) return null;
  const pct = stats.chunks > 0 ? Math.round((stats.embedded / stats.chunks) * 100) : 0;
  const complete = stats.chunks > 0 && stats.chunks === stats.embedded;
  return (
    <div className="border-edge bg-paper/60 border-t px-4 py-3" data-testid="index-controls">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {complete && <Check size={15} className="text-accent" aria-hidden />}
          <strong>
            {stats.paused
              ? 'Paused'
              : complete
                ? 'Up to date'
                : stats.chunks
                  ? `${pct}% indexed`
                  : 'No text to index'}
          </strong>
          <span className="text-ink/70">
            {stats.notes} {stats.notes === 1 ? 'note' : 'notes'} · {stats.embedded} of{' '}
            {stats.chunks} {stats.chunks === 1 ? 'passage' : 'passages'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => onPause(!stats.failed && !stats.paused)}
          className="border-edge bg-raised rounded-md border px-3 py-1.5 font-medium"
        >
          {stats.paused || stats.failed ? 'Resume' : 'Pause'}
        </button>
      </div>
      {stats.failed && (
        <p role="alert" className="mt-2 text-xs">
          Indexing stopped. Check the model connection and resume to retry. Keyword search is
          available.
        </p>
      )}
      {!complete && stats.chunks > 0 && (
        <progress
          className="accent-accent mt-2 h-1.5 w-full"
          value={stats.embedded}
          max={stats.chunks}
          aria-label="Passages indexed"
        />
      )}
      <details className="mt-2 text-xs">
        <summary className="text-ink/75 cursor-pointer py-1">Index maintenance</summary>
        <p className="text-ink/75 my-2">
          Both actions regenerate vectors and may incur provider charges.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onRebuild}
            className="border-edge bg-raised rounded-md border px-3 py-2"
          >
            Rebuild entire index
          </button>
          <button
            type="button"
            onClick={onClear}
            className="border-edge bg-raised rounded-md border px-3 py-2"
          >
            Refresh embeddings only
          </button>
        </div>
      </details>
    </div>
  );
}
