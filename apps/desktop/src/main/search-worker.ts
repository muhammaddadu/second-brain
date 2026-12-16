/** Electron utility process. Only this process opens the desktop index or loads inference. */
import {
  backlinksFromLinks,
  buildGraph,
  createLinkReader,
  type GraphData,
  indexPath,
  multiHopRecall,
  openSearchIndex,
  openVault,
  rebuildIndex,
  resolveWikilink,
  syncIndex,
  type VaultLinks,
} from '@brain/core';
import type { ProviderSecretInput, Settings, VaultInfo } from '../shared/ipc';
import { createEmbeddingService } from './embedding-service';
import type { Reply, Request, SearchCommand } from './search-process';

function post(reply: Reply) {
  process.parentPort.postMessage(reply);
}

function open(info: VaultInfo, cacheDir: string, settings: Settings, secret: ProviderSecretInput) {
  const vault = openVault(info.root, { defaultFormat: info.defaultFormat });
  const index = openSearchIndex(indexPath(vault));
  const reader = createLinkReader(vault);
  let links: Promise<VaultLinks> | undefined;
  let graph: Promise<GraphData> | undefined;
  function snapshot() {
    links ??= reader.collect(index.indexedPaths());
    return links;
  }
  function invalidateGraph() {
    graph = undefined;
    post({ updated: true });
  }
  const embeddings = createEmbeddingService({
    index,
    builtinCacheDir: cacheDir,
    getSettings: () => settings,
    activeSecret: () => secret,
    pushStatus: (status) => post({ status }),
    onEmbedded: invalidateGraph,
  });

  async function refresh(next: Settings, nextSecret: ProviderSecretInput) {
    settings = next;
    secret = nextSecret;
    await embeddings.refresh();
    invalidateGraph();
    void embeddings.runPass();
  }

  // Reads of the graph, backlinks and note picker share one snapshot per change batch.
  // A provider round trip never holds the keyword queue.
  let keyword = Promise.resolve();
  function enqueue(work: () => Promise<void>, changed?: readonly string[]) {
    const result = keyword.then(work).then(() => {
      reader.invalidate(changed);
      links = undefined;
      invalidateGraph();
      void embeddings.runPass();
    });
    keyword = result.catch((error) => console.error('Keyword indexing failed', error));
    return result;
  }
  void enqueue(() => syncIndex(vault, index));
  void keyword.then(() => refresh(settings, secret)).catch(console.error);

  async function getGraph(threshold?: number, maxNeighbors?: number) {
    await keyword;
    const model = embeddings.provider()?.model;
    const build = async () =>
      buildGraph(index, {
        links: (await snapshot()).links,
        ...(model ? { model } : {}),
        ...(threshold !== undefined ? { threshold } : {}),
        ...(maxNeighbors !== undefined ? { maxNeighbors } : {}),
      });
    if (threshold !== undefined || maxNeighbors !== undefined) return build();
    graph ??= build();
    return graph;
  }

  async function execute(command: Exclude<SearchCommand, ['open', ...unknown[]]>) {
    switch (command[0]) {
      case 'refresh':
        return refresh(command[1], command[2]);
      case 'changed':
        return enqueue(() => syncIndex(vault, index, command[1]), command[1]);
      case 'rebuildIndex':
        return enqueue(() => rebuildIndex(vault, index));
      case 'clearSemanticIndex':
        return enqueue(() => index.transaction(async () => index.clearEmbeddings()));
      case 'importing':
        return embeddings.setImporting(command[1]);
      case 'pauseIndexing':
        return embeddings.setPaused(command[1]);
      case 'indexStats':
        return embeddings.stats();
      case 'listModels':
        return embeddings.listModels(command[1], command[2]);
      case 'testProvider':
        return embeddings.test();
      case 'builtinModelReady':
        return embeddings.builtinReady();
      case 'downloadBuiltinModel':
        return embeddings.downloadBuiltin();
      case 'search':
        return embeddings.search(command[1], command[2]);
      case 'keywordSearch':
        return {
          hits: index.search(command[1], command[2]),
          semantic: Boolean(embeddings.provider()),
        };
      case 'graph':
        return getGraph(command[1]);
      case 'recall':
        return multiHopRecall(
          await getGraph(command[2]?.threshold, command[2]?.maxNeighbors),
          command[1],
          command[2],
        );
      case 'backlinks':
        await keyword;
        return backlinksFromLinks(await snapshot(), command[1]);
      case 'resolveLink':
        await keyword;
        return resolveWikilink(command[1], index.graphNotes());
      case 'noteRefs':
        await keyword;
        return index.graphNotes().map(({ path, title }) => ({ path, title }));
    }
  }
  return { execute, close: () => index.close() };
}

let service: ReturnType<typeof open> | undefined;
async function receive(request: Request | 'close') {
  if (request === 'close') {
    service?.close();
    process.exit(0);
  }
  const { id, command } = request;
  try {
    if (command[0] === 'open') {
      service = open(command[1], command[2], command[3], command[4]);
      post({ id, value: undefined });
    } else {
      if (!service) throw new Error('Search unavailable');
      post({ id, value: await service.execute(command) });
    }
  } catch (error) {
    post({ id, error: error instanceof Error ? error.message : String(error) });
  }
}
process.parentPort.on('message', ({ data }) => void receive(data));
