# Getting Started

> **This doc owns:** running the project locally — prerequisites, install, dev loop. **For what the commands do architecturally see** [app-architecture](../architecture/app-architecture.md); **for the command list see** [AGENTS.md → Commands](../../AGENTS.md#commands).

As of [E3](../product/epics/E3-file-actions.md), the repo is a pnpm monorepo with `@brain/core` (all vault I/O + Markdown import/export + a file watcher) and `@brain/desktop` (the Electron shell — folder tree with a right-click file-actions menu, BlockNote editor with autosave, tag editing, diagrams, live external-change updates and a conflict guard).

## Prerequisites

- **Node 24 LTS** recommended (also supported on 22.13+ in the 22.x line and Node 26+).
- **pnpm** (via `corepack enable`, or install directly). The repo pins `packageManager` in `package.json`.

## Install & verify

```sh
pnpm install
pnpm build  # generate core types and the bundled agent commands
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

All four must pass before any change is done ([AGENTS.md → Commands](../../AGENTS.md#commands)).

## Preview linked notes

In a scratch vault, open **Living Collections → Try sample**. Read the proposed additions and follow the project and person links after installing. Remove the sample from the library when finished. See [Living Collections](agent-integration.md#living-collections) for connector setup and scheduling.

## Try project memory in development

After the build, run `BRAIN_VAULT=/absolute/path/to/a/scratch-vault pnpm dev`. Choose **Agent memory → Add project** and select a test project. From the project, use the [proposal and recall example](agent-integration.md#project-memory) with the same vault. The development CLI is `node /absolute/path/to/second-brain/packages/cli/dist/cli.js`. Approve a proposal, repeat the query, then retire it and confirm it no longer appears. Project memory requires version 0.4.0 or later.

## Dev loop

- `pnpm dev` — launches the desktop app with HMR. On first run it shows the welcome screen (create a fresh vault in one click, open a folder, or reopen a recent one). To skip setup and point at a specific vault: `BRAIN_VAULT=/path/to/vault pnpm dev`.
- `pnpm dev:web` — marketing one-pager (`apps/web`) at http://localhost:5173.
- `pnpm test` — one-shot Vitest run across the workspace (core unit tests).
- `pnpm test:e2e` builds the app and runs Playwright with hidden Electron windows. The renderer, preload, IPC and file operations are real. On Linux use `BRAIN_E2E_HEADED=1 xvfb-run --auto-servernum pnpm test:e2e` as in CI. Electron draws normal windows inside the private virtual display. Nothing opens on your desktop.
- After building, run one spec with `pnpm --filter @brain/desktop exec playwright test collections.spec.ts`. It also runs in the background. Rebuild if you changed application code.
- On macOS the test runner uses a disposable copy of the development Electron bundle so it can start without a Dock icon. The native Dock and menu bar test needs a visible session and stays out of the background run. When a visible test is appropriate, use `BRAIN_E2E_HEADED=1 pnpm --filter @brain/desktop exec playwright test background-index.spec.ts -g 'macOS moves'`. The installed app ignores the test setting.
- `pnpm format` — apply Biome formatting fixes.

## Fix a Markdown header

If the YAML between the first two `---` lines is invalid, the desktop app shows the note’s text with autosave paused. Choose **Edit header**, correct the fields and choose **Save header**. For example, a title with a colon and a space needs quotes, as in `title: "Walks: autumn plans"`. Second Brain backs up the original in the vault’s trash and leaves the Markdown body unchanged.

If you fix the file elsewhere, the note reloads automatically unless you have a header draft open. In that case, copy any edits you want to keep before choosing **Reload from disk**.

## Draw with Excalidraw

Select **New drawing** in the sidebar or right-click a folder to create one there. Type a name and press Enter. To edit an existing scene, put the `.excalidraw` file anywhere in your vault and select it in the sidebar. Changes save automatically. If someone edits the same file elsewhere, choose **Reload** to open their version. If you keep editing, Second Brain puts your changes in **Recovered drawing** at the vault root.

Search by filename or text on the canvas. The editor and fonts load locally when you open a drawing. Keep the original files when exporting notes to Markdown, as drawings are separate files.

## Choose a search model

Keyword search works immediately, including titles and filenames. To search by meaning, open **Settings → Semantic search**, choose **Built-in**, select a model and download it once. Only the active vault is watched. The app checks for changes made while it was closed the next time you open it.

| Local model | Approximate download | Expected note ranked first |
| --- | ---: | ---: |
| [MiniLM](https://huggingface.co/Xenova/all-MiniLM-L6-v2) | 24 MB | 9/12 |
| [EmbeddingGemma](https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX) | 225 MB | 12/12 |
| [EmbeddingGemma 2](https://huggingface.co/onnx-community/embeddinggemma-2-ONNX) | 220 MB | 9/12 |

These are direct cosine rankings on [12 synthetic English coding questions](../../packages/core/scripts/coding-questions.json) on an M1 Max, using quantised weights. The test excludes keyword ranking and uses no personal notes. MiniLM was quickest. Try it first if memory or battery life matters. To repeat the test offline after building, set `BRAIN_EMBED_CACHE` to the directory containing downloaded models and run `node packages/core/scripts/compare-models.mjs`. Missing models are skipped.

If you already run Ollama or LM Studio, select it and use **Scan this machine**. Choose an embedding model, then test the connection. [Qwen3 Embedding](https://ollama.com/library/qwen3-embedding) is an option for code. Its local server handles inference. A remote endpoint receives the text you send it. For model comparisons, use your own queries and check whether the note you wanted comes first.

On eligible Macs with [Apple Intelligence](https://developer.apple.com/documentation/foundationmodels) ready, you can summarise up to three search excerpts on demand. The helper uses the on-device model without tools. Check its answer against the linked notes. No summary is saved. Search still works if the model is unavailable.

## Reopen Second Brain from the Mac menu bar

Close the last window to move Second Brain from the Dock to the swallow in the menu bar. Click the swallow and choose **Open Second Brain** to reopen your vault and bring back the Dock icon. Minimising the window keeps it in the Dock.

If you quit the editor with background indexing enabled and a supported model downloaded, the swallow stays available while the helper runs. Choose **Quit Second Brain** from the swallow menu to stop the helper for this session. Your indexing preference stays the same.

## Keep search up to date after quitting

In **Settings → Semantic search**, choose a built-in model, download it and turn on **Keep search up to date after quitting**. This is optional. Pausing indexing before closing skips this session. Reopen the app to stop the helper and turn the option off to prevent another session. There is no login item.

After the last window closes, a separate watcher looks after the last open vault. It waits for external power and 15 seconds of quiet, then checks for changes missed during handover. Later batches check only changed notes. A burst of writes gets up to 90 seconds to settle. The model runs in a low-priority process that exits after each batch. The helper uses no cloud credentials and never downloads a model.

On macOS, power notifications pause work on battery, in Low Power Mode or under serious thermal pressure. Windows and Linux check power before each batch, every 30 seconds during work and every ten minutes while waiting for power. When the queue is empty there is no power timer. A change of power source can interrupt a batch. The next pass reuses committed embeddings.

## Developing against a vault

Core operates on any directory as a vault. Tests never touch a personal vault — they build a throwaway temp-dir vault with synthetic notes via the `createFixtureVault` helper in `packages/core/src/test-support/` (the desktop E2E seeds its own temp vault the same way). For manual runs, make an empty scratch folder and pass it via `BRAIN_VAULT`; **never point tests, fixtures, or `BRAIN_VAULT` at a real vault** ([AGENTS.md → Git Conventions](../../AGENTS.md#git-conventions)).

## What's next

Search & RAG ([E4](../product/epics/E4-search-rag.md)) — the SQLite FTS + vector index and the ⌘K overlay — then the CLI ([E5](../product/epics/E5-cli.md)) and MCP server ([E6](../product/epics/E6-mcp-rules.md)). Orient on build order via the [epics index](../product/epics/index.md).
