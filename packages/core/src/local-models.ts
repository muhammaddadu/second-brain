/** Pure metadata shared with the settings screen. Sizes include tokenizer files. */
export const BUILTIN_EMBEDDING_MODEL = 'onnx-community/embeddinggemma-300m-ONNX';
export const GEMMA_2 = 'onnx-community/embeddinggemma-2-ONNX';
export const MINILM = 'Xenova/all-MiniLM-L6-v2';

export const LOCAL_MODELS = [
  {
    id: MINILM,
    correct: 9,
    name: 'MiniLM',
    size: '24 MB',
    detail: 'Fast English search on older or low-memory devices',
  },
  {
    id: BUILTIN_EMBEDDING_MODEL,
    correct: 12,
    name: 'EmbeddingGemma',
    size: '225 MB',
    detail: 'Everyday search across multiple languages',
  },
  {
    id: GEMMA_2,
    correct: 9,
    name: 'EmbeddingGemma 2',
    size: '220 MB',
    detail: 'Mixed code and prose on faster devices',
  },
] as const;

export function localInput(model: string, text: string, role: 'query' | 'document'): string {
  if (model !== GEMMA_2 && model !== BUILTIN_EMBEDDING_MODEL) return text;
  return role === 'query' ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
}
