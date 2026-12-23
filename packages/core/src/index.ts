/**
 * Public surface of @brain/core — the only entry point shells import. Internal helpers stay out
 * (tests import module files directly). The renderer value-imports pure constants/helpers via the
 * side-effect-free `@brain/core/paths` subexport instead of this barrel (which pulls in fs/sqlite).
 */

export {
  AGENT_GUIDE_VERSION,
  agentGuideBody,
  renderAgentGuide,
  syncAgentGuide,
} from './agent-guide.js';
export {
  type MemoryInbox,
  memoryInbox,
  type ProposalOptions,
  proposeLesson,
  type ReviewLesson,
  recallLessons,
  reviewLesson,
  setMemoryProject,
} from './agent-memory.js';
export {
  captureDirective,
  DEFAULT_RECALL_BUDGET,
  isRecallWorthwhile,
  MCP_INSTRUCTIONS,
  promptSearchTerms,
  type RecallBudget,
  type RecallNote,
  recallContext,
  recallQueries,
  rulesSection,
  sessionStartContext,
} from './ambient.js';
export { blocksToText } from './blocks-text.js';
export * from './collections/assistant.js';
export * from './collections/audience.js';
export * from './collections/detection.js';
export * from './collections/model.js';
export * from './collections/notes.js';
export * from './collections/replies.js';
export * from './collections/runtime.js';
export * from './collections/schedule.js';
export * from './collections/sources.js';
export {
  type ConvertNoteResult,
  type ConvertProgress,
  type ConvertVaultResult,
  convertNote,
  convertVault,
} from './convert.js';
export {
  addProperty,
  createDatabase,
  type DatabaseRow,
  type DatabaseSchema,
  type DatabaseViewDef,
  listDatabases,
  listRows,
  PROPERTY_TYPES,
  type PropertyDef,
  type PropertyType,
  readDatabase,
  renameProperty,
  setRowProperty,
  validateValue,
  writeDatabase,
} from './database.js';
export { createDrawing, readDrawing, saveDrawing } from './drawing.js';
export {
  BUILTIN_EMBEDDING_MODEL,
  cosineSimilarity,
  createEmbeddingAdapter,
  DEFAULT_EMBEDDING_SETTINGS,
  type DiscoveredProvider,
  type EmbeddingAdapter,
  type EmbeddingProvider,
  type EmbeddingSettings,
  fuseRankings,
  LMSTUDIO_BASE_URL,
  OLLAMA_BASE_URL,
  PROVIDER_KINDS,
  type ProviderConfig,
  type ProviderKind,
  type ProviderSecrets,
  scanLocalProviders,
  type TestResult,
} from './embeddings.js';
export { BEDROCK_EMBEDDING_MODELS } from './embeddings-bedrock.js';
export { embeddingAdapterFromEnv } from './embeddings-env.js';
export { localModelReady } from './embeddings-local.js';
export {
  CURRENT_ENVELOPE_VERSION,
  getTags,
  type NoteEnvelope,
  type NoteMeta,
  parseNote,
  serializeNote,
  setTags,
} from './envelope.js';
export {
  InvalidPathError,
  NoteConflictError,
  NoteExistsError,
  NoteParseError,
  VaultError,
} from './errors.js';
export { type FrontmatterDoc, joinFrontmatter, splitFrontmatter } from './frontmatter.js';
export {
  buildGraph,
  type GraphData,
  type GraphEdge,
  type GraphNode,
  type GraphOptions,
} from './graph.js';
export {
  HOOK_CLIENTS,
  HOOK_EVENT_KINDS,
  type HookClient,
  type HookEvent,
  type HookEventKind,
  type HookOutcome,
  NO_OUTCOME,
  parseHookPayload,
  parseHookStdin,
  renderHookResponse,
  supportsInjection,
} from './hooks.js';
export {
  exportNoteToMarkdown,
  exportVaultToMarkdown,
  importMarkdownAsNote,
  snapshotToMarkdown,
} from './import-export.js';
export { IMPORTABLE_EXTENSIONS, type ImportResult, importFileAsNote } from './import-file.js';
export {
  backlinksFromLinks,
  collectVaultLinks,
  createLinkReader,
  getBacklinks,
  type VaultLink,
  type VaultLinks,
} from './links.js';
export { blocksToMarkdown, markdownToBlocks, setMarkdownConverter } from './markdown.js';
export {
  markdownToPlainText,
  parseMarkdownNote,
  readMarkdownNoteText,
  serializeMarkdownNote,
  unwrapHardBreaks,
} from './markdown-note.js';
export type { LessonProposal, LessonStatus } from './memory-read.js';
export {
  type NoteFormat,
  type NoteText,
  noteFormat,
  noteFormatForPath,
} from './note-format.js';
export {
  AGENT_GUIDE_FILE,
  AGENT_MEMORY_FILE,
  BRAIN_DIR,
  DATABASE_FILE,
  DEFAULT_NOTE_FORMAT,
  entryName,
  GIT_DIR,
  IGNORED_DIRNAMES,
  INDEX_DB,
  isDrawing,
  isIgnoredDirName,
  isIgnoredPath,
  isNoteFile,
  isReservedRootFile,
  MARKDOWN_NOTE_EXTENSION,
  NOTE_EXTENSION,
  NOTE_EXTENSIONS,
  NOTE_FORMAT_EXTENSIONS,
  NOTE_FORMAT_IDS,
  type NoteFormatId,
  noteDisplayName,
  noteExtensionOf,
  noteFormatOf,
  notePathInFormat,
  noteTitle,
  ORDER_FILE,
  RESERVED_ROOT_FILES,
  RULES_FILE,
  SNIPPET_CLOSE,
  SNIPPET_OPEN,
  TRASH_DIRNAME,
  VAULT_MARKER_FILE,
} from './paths.js';
export {
  ALL_EDGE_KINDS,
  DEFAULT_RECALL_HOPS,
  DEFAULT_RECALL_LIMIT,
  type EdgeKind,
  MAX_RECALL_HOPS,
  type MultiHopRecallOptions,
  multiHopRecall,
  parseEdgeKinds,
  type RecallHit,
  type RecallHopEdge,
  type RecallRelatedOptions,
  type RecallResult,
  recallRelated,
} from './recall.js';
export {
  type EmbedProgress,
  embedPending,
  hybridSearch,
  type IndexEntry,
  indexPath,
  openSearchIndex,
  rebuildIndex,
  reindexNote,
  type SearchHit,
  type SearchIndex,
  syncIndex,
} from './search.js';
export {
  analyzeSpreadsheet,
  type ImportAnalysis,
  type ImportProgress,
  importSpreadsheetAsDatabase,
  isSpreadsheet,
  MAX_DATABASE_ROWS,
  type Sheet,
  type SheetPlan,
  type SpreadsheetImportResult,
} from './spreadsheet.js';
export {
  isWorthCapturing,
  renderSkeleton,
  type SessionSkeleton,
  sessionSkeleton,
} from './transcript.js';
export { listTree, type TreeNode, type TreeNodeType } from './tree.js';
export {
  type Clock,
  type CreateNoteInput,
  createFolder,
  createFolderWithUniqueName,
  createNote,
  createNoteWithUniqueName,
  defaultNoteExtension,
  type EditorNote,
  emptyTrash,
  hashNote,
  moveFolder,
  moveNote,
  openVault,
  type RepairResult,
  readEditorNote,
  readNote,
  readNoteSnapshot,
  readNoteText,
  readRules,
  renameFolder,
  renameNote,
  repairFrontmatter,
  restoreFromTrash,
  setFolderOrder,
  setNoteTitle,
  titleToFilenameBase,
  trashFolder,
  trashNote,
  updateNoteBlocks,
  updateNoteBlocksGuarded,
  updateNoteGuarded,
  updateNoteTags,
  updateNoteTitle,
  type Vault,
  type VaultOptions,
  writeNote,
  writeRules,
} from './vault.js';
export {
  CURRENT_MARKER_VERSION,
  detectVaultFormat,
  ensureBrainGitignored,
  type InitVaultOptions,
  initVault,
  isVault,
  loadVault,
  readVaultMarker,
  setDefaultNoteFormat,
  type VaultMarker,
} from './vault-init.js';
export { searchProvider, searchVault } from './vault-search.js';
export {
  type VaultChange,
  type VaultEventType,
  type VaultWatcher,
  watchVault,
} from './watcher.js';
export {
  type NoteRef,
  parseWikilinks,
  resolveWikilink,
  type WikiLink,
  wikilinkTargets,
} from './wikilinks.js';
