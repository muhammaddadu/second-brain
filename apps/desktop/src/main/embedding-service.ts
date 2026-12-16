/** One active provider per vault. The main process supplies settings and resolves keychain data. */
import {
  BUILTIN_EMBEDDING_MODEL,
  createEmbeddingAdapter,
  type EmbeddingAdapter,
  embedPending,
  hybridSearch,
  localModelReady,
  type ProviderConfig,
  type ProviderKind,
  type SearchHit,
  type SearchIndex,
  type TestResult,
} from '@brain/core';
import type { IndexStats, IndexStatus, ProviderSecretInput, Settings } from '../shared/ipc';

/** What the service needs from the surrounding app shell (things `index.ts` owns). */
export interface EmbeddingServiceDeps {
  index: SearchIndex;
  onEmbedded(): void;
  /** Current user settings (for the embedding config). */
  getSettings(): Settings;
  /** Current provider credentials, never exposed to the renderer. */
  activeSecret(): ProviderSecretInput;
  /** Broadcast indexing status to the renderer. */
  pushStatus(status: IndexStatus): void;
  /** Directory where the built-in on-device model is cached (app userData). */
  builtinCacheDir: string;
}

export interface EmbeddingService {
  /** The active adapter (for search), or null when semantic search is off / misconfigured. */
  provider(): EmbeddingAdapter | null;
  /** Rebuild the active adapter from settings + secrets (call on startup / settings change). */
  refresh(): Promise<void>;
  runPass(): Promise<void>;
  search(query: string, limit?: number): Promise<SearchHit[]>;
  setImporting(active: boolean): void;
  /** Models a provider offers (uses its saved config + secret); [] if it can't enumerate. */
  listModels(kind: ProviderKind, secret: ProviderSecretInput): Promise<string[]>;
  /** Test the currently-configured provider end-to-end. */
  test(): Promise<TestResult>;
  /** Counts + model + paused, for the settings screen. */
  stats(): IndexStats;
  /** Pause/resume the embedding pass; resuming kicks it off again. */
  setPaused(paused: boolean): void;
  /** Whether the built-in on-device model is already downloaded. */
  builtinReady(): boolean;
  /** Download + warm up the built-in model (progress via pushStatus), then index. */
  downloadBuiltin(): Promise<void>;
}

export function createEmbeddingService(deps: EmbeddingServiceDeps): EmbeddingService {
  // Active adapter (null = keyword-only). `running` guards against overlapping passes — a running
  // pass re-queries pending chunks, so it naturally absorbs work queued while it runs.
  let adapter: EmbeddingAdapter | null = null;
  let running = false;
  let requested = false;
  let importing = false;
  let generation = 0;
  let paused = false;
  let downloading = false;
  let failed = false;

  /**
   * The config for a provider kind, falling back to an empty config so callers can probe any kind.
   * Injects the runtime cache dir for the built-in on-device model (not persisted in settings).
   */
  function configFor(kind: ProviderKind): ProviderConfig {
    const config = deps.getSettings().embedding.configs[kind] ?? { kind };
    return kind === 'builtin'
      ? { ...config, cacheDir: deps.builtinCacheDir, localFilesOnly: true }
      : config;
  }

  /** True once the built-in on-device model has been downloaded to the cache dir. */
  function builtinReady(): boolean {
    const model = configFor('builtin').model || BUILTIN_EMBEDDING_MODEL;
    return localModelReady(deps.builtinCacheDir, model);
  }

  /** Don't auto-download the built-in model on a background pass — wait for explicit consent. */
  function awaitingBuiltinDownload(): boolean {
    const { embedding } = deps.getSettings();
    return embedding.enabled && embedding.kind === 'builtin' && !builtinReady();
  }

  /**
   * (Re)build the active adapter. Deliberately **without** a download-progress callback: the
   * long-lived adapter also embeds search queries, and Transformers.js fires (cached) progress
   * events on every load — wiring the callback here left the UI stuck on "Downloading… 100%".
   * Download progress is reported only by the explicit {@link EmbeddingService.downloadBuiltin}.
   */
  async function refresh(): Promise<void> {
    const { embedding } = deps.getSettings();
    const revision = ++generation;
    adapter = null;
    failed = false;
    if (embedding.kind === 'openai' && !deps.activeSecret().apiKey) return;
    const next =
      embedding.enabled && !awaitingBuiltinDownload()
        ? await createEmbeddingAdapter(configFor(embedding.kind), deps.activeSecret())
        : null;
    if (generation === revision) adapter = next;
  }

  async function runPass(): Promise<void> {
    if (running) {
      requested = true;
      return;
    }
    if (paused || importing || !adapter) return;
    const active = adapter;
    let embedded = false;
    running = true;
    failed = false;
    try {
      await embedPending(
        deps.index,
        active,
        (p) => {
          if (p.done > 0) embedded = true;
          if (p.total > 0 && p.done < p.total) {
            deps.pushStatus({ state: 'indexing', done: p.done, total: p.total });
          }
        },
        () => !paused && !importing && active === adapter,
      );
    } catch (error) {
      if (adapter === active) failed = true;
      console.error('embedding pass failed', error);
    } finally {
      running = false;
      if (embedded) deps.onEmbedded();
      deps.pushStatus({ state: 'idle', done: 0, total: 0 });
      if (requested) {
        requested = false;
        void runPass();
      }
    }
  }

  return {
    provider: () => adapter,
    refresh,
    runPass,

    search(query, limit) {
      return hybridSearch(deps.index, query, adapter, limit);
    },

    setImporting(active) {
      importing = active;
      if (!active) void runPass();
    },

    async listModels(kind: ProviderKind, secret: ProviderSecretInput): Promise<string[]> {
      const probe = await createEmbeddingAdapter(
        { ...configFor(kind), model: configFor(kind).model || 'probe' },
        secret,
      );
      return probe ? probe.listModels() : [];
    },

    async test(): Promise<TestResult> {
      if (!adapter) return { ok: false, message: 'Finish setting up the provider first.' };
      return adapter.testConnection();
    },

    stats(): IndexStats {
      // Scope "embedded" to the active model so a previous model's vectors don't inflate the count.
      const model = adapter?.model ?? null;
      const counts = deps.index.stats(model ?? undefined);
      return { ...counts, embedded: model ? counts.embedded : 0, model, paused, failed };
    },

    setPaused(next: boolean): void {
      paused = next;
      if (!paused) void runPass(); // resuming picks up where it left off
    },

    builtinReady,

    async downloadBuiltin(): Promise<void> {
      if (downloading) return;
      downloading = true;
      const revision = generation;
      deps.pushStatus({ state: 'downloading', done: 0, total: 100 });
      try {
        const warmup = await createEmbeddingAdapter(
          { ...configFor('builtin'), localFilesOnly: false },
          {},
          (pct) => deps.pushStatus({ state: 'downloading', done: pct, total: 100 }),
        );
        if (!warmup) throw new Error('Cannot initialise the local model');
        await warmup.embed(['warm up']);
        // Reuse the loaded pipeline. A second copy can exhaust memory on smaller devices.
        if (
          revision === generation &&
          deps.getSettings().embedding.enabled &&
          deps.getSettings().embedding.kind === 'builtin'
        ) {
          adapter = warmup;
        }
      } finally {
        downloading = false;
        deps.pushStatus({ state: 'idle', done: 0, total: 0 });
        if (generation === revision) void runPass();
      }
    },
  };
}
