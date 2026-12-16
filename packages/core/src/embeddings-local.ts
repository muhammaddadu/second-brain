/**
 * Built-in on-device embedding adapter (ADR 0008). Runs a small model — EmbeddingGemma-300M by
 * default — locally via Transformers.js (ONNX), so note text never leaves the machine and there's
 * no runtime to install. Kept in its own module and imported lazily by the factory, so the (heavy)
 * Transformers.js + ONNX runtime only loads when the built-in provider is actually used. The model
 * downloads once to the app's cache directory, then runs fully offline.
 */
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import type { FeatureExtractionPipeline } from '@huggingface/transformers';
import type { EmbeddingAdapter, TestResult } from './embeddings.js';
import { BUILTIN_EMBEDDING_MODEL, GEMMA_2, localInput, MINILM } from './local-models.js';

function precision(model: string, cacheDir?: string) {
  if (model === MINILM) return 'q8';
  if (model === GEMMA_2) return 'q4';
  if (model === BUILTIN_EMBEDDING_MODEL) {
    // Keep existing installs offline and compatible with their original, unprefixed index.
    if (cacheDir && existsSync(join(cacheDir, model, 'onnx/model.onnx_data'))) return 'fp32';
    return 'q4';
  }
  return 'fp32';
}

export function localModelReady(cacheDir: string, model: string): boolean {
  const dtype = precision(model, cacheDir);
  const weights = dtype === 'q8' ? 'model_quantized' : dtype === 'q4' ? 'model_q4' : 'model';
  const required = [
    'config.json',
    'tokenizer.json',
    'tokenizer_config.json',
    `onnx/${weights}.onnx`,
  ];
  if (model === GEMMA_2 || model === BUILTIN_EMBEDDING_MODEL)
    required.push(`onnx/${weights}.onnx_data`);
  return required.every((file) => existsSync(join(cacheDir, model, file)));
}

/** Chunks embedded per call — small, since inference is CPU-bound and serialized on-device. */
const LOCAL_BATCH = 8;

/** Reports the one-time model download as a 0–100 percentage. */
export type DownloadProgress = (percent: number) => void;

export function createLocalAdapter(
  model: string,
  cacheDir?: string,
  onProgress?: DownloadProgress,
  localFilesOnly = false,
): EmbeddingAdapter {
  let dims: number | null = null;
  let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;
  const dtype = precision(model, cacheDir);

  // Aggregate per-file download progress into one overall percentage.
  function progressCallback(): (info: import('@huggingface/transformers').ProgressInfo) => void {
    const files = new Map<string, { loaded: number; total: number }>();
    return (info) => {
      if (info.status !== 'progress' || !info.file || typeof info.total !== 'number') return;
      files.set(info.file, { loaded: info.loaded ?? 0, total: info.total });
      let loaded = 0;
      let total = 0;
      for (const f of files.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      if (total > 0) onProgress?.(Math.min(100, Math.round((loaded / total) * 100)));
    };
  }

  // Load Transformers.js + the model on first use; cache the pipeline for the adapter's lifetime.
  function getExtractor() {
    extractorPromise ??= (async () => {
      const { pipeline, AutoConfig } = await import('@huggingface/transformers');
      const options = {
        ...(cacheDir ? { cache_dir: cacheDir } : {}),
        local_files_only: localFilesOnly,
        ...(onProgress ? { progress_callback: progressCallback() } : {}),
      };
      const config = await AutoConfig.from_pretrained(model, options);
      if (model === GEMMA_2) {
        // Second Brain indexes text. The image and audio encoders are unnecessary downloads.
        Object.assign(config, { vision_config: null, audio_config: null });
      }
      const threads = Math.min(2, Math.max(1, availableParallelism() - 1));
      return pipeline('feature-extraction', model, {
        ...options,
        config,
        dtype,
        session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 },
      });
    })();
    return extractorPromise;
  }

  async function embed(
    texts: string[],
    role: 'query' | 'document' = 'document',
  ): Promise<number[][]> {
    if (texts.length === 0) return [];
    const extractor = await getExtractor();
    const out: number[][] = [];
    for (const text of texts) {
      const input = dtype === 'fp32' ? text : localInput(model, text, role);
      const result = await extractor(input, { pooling: 'mean', normalize: true });
      const vec = Array.from(result.data);
      dims = vec.length;
      out.push(vec);
    }
    return out;
  }

  return {
    kind: 'builtin',
    // A legacy full-precision cache uses unprefixed inputs. Keep its vectors separate
    // when the CLI and desktop share the index but have different model caches.
    model: model === BUILTIN_EMBEDDING_MODEL && dtype === 'q4' ? `${model}:q4-search` : model,
    privacyMode: () => 'local',
    maxBatch: () => LOCAL_BATCH,
    dimensions: () => dims,
    async listModels(): Promise<string[]> {
      return [model];
    },
    async testConnection(): Promise<TestResult> {
      try {
        const [vec] = await embed(['connection test']);
        if (!vec || vec.length === 0) {
          return { ok: false, message: 'The on-device model loaded but returned no embedding.' };
        }
        return {
          ok: true,
          message: `Ready — ${vec.length}-dimension embeddings, fully on-device.`,
          dimensions: vec.length,
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { ok: false, message: `Could not load the on-device model: ${msg}` };
      }
    },
    embed,
  };
}
