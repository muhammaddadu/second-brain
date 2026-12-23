<h1 align="center">Second Brain</h1>

<p align="center">A local-first notes vault you <strong>and your AI agents</strong> share. Your notes stay plain files on your machine — nothing leaves by default.</p>

<p align="center">
  <img src="docs/assets/demo.gif" alt="Second Brain — create a vault, write, search, databases, and the knowledge graph" width="820">
</p>

<p align="center">
  <a href="https://muhammaddadu.github.io/second-brain/"><strong>Website</strong></a>
  ·
  <a href="https://github.com/muhammaddadu/second-brain/releases/latest"><strong>Download</strong></a>
  ·
  <a href="https://github.com/muhammaddadu/second-brain">Star on GitHub</a>
</p>

---

Second Brain is a cross-platform desktop app for keeping notes in folders you own, edited in a rich [BlockNote](https://www.blocknotejs.org/) editor. Its defining idea: the whole vault is **readable and writable by AI agents** — through a CLI and an MCP server — following rules you define, so you can ask an assistant to "summarise my last 24 hours and file it where it belongs." Full-text + semantic search makes everything findable, for you and for agents.

## Highlights

- **[Living Collections](docs/guides/agent-integration.md#living-collections).** Try a local sample, or connect Outlook, a WhatsApp bridge or a JSON feed. Preview linked People and Projects notes before scheduling updates. On WhatsApp, choose individual chats, all current chats, new chats only or everyone, with exclusions.
- **[Automatic WhatsApp replies](docs/guides/agent-integration.md#automatic-whatsapp-replies).** With separate approval, Codex or Claude Code writes a fresh reply and checks it before sending. Review who can receive replies and what conversation history and People note excerpts your provider may see. There’s no review prompt for each send.
- **Local-first & private.** Notes are plain `.note.json` files (Markdown import/export everywhere). The search index is derived and rebuildable; remote embeddings, message connections and CLI summaries are optional.
- **Rich editor.** BlockNote with inline **Mermaid diagrams**, and **`[[wikilinks]]`** with backlinks.
- **Find anything.** Keyword (SQLite FTS) + optional **semantic search** — including a **built-in on-device model** (EmbeddingGemma), or Ollama / LM Studio / OpenAI / Bedrock. Plus a **knowledge graph** of tag, semantic, and link relationships.
- **Databases.** Turn a folder into a table/board with typed properties — each row is just a note.
- **Agent access.** A `brain` CLI and a `brain-mcp` MCP server (thin shells over one core library), plus one-click install of the vault "contract" into Claude Code / Codex / Gemini, and an owner-editable `RULES.md`.
- **Import.** Drag in `.md`, `.txt`, `.docx`, or `.pdf` and it converts to a note.

## Install

Download the installer for your platform from the **[latest release](https://github.com/muhammaddadu/second-brain/releases/latest)**, then:

- **macOS** — open the `.dmg` (Apple Silicon: `…-arm64.dmg`; Intel: `…-x64.dmg`) and drag **Second Brain** to Applications. First launch: **right-click the app → Open → Open** (the builds aren't notarized yet, so a normal double-click is blocked). If macOS says the app "is damaged", run `xattr -cr "/Applications/Second Brain.app"` once.
- **Windows** — run the `.exe` installer. SmartScreen may warn (unsigned): **More info → Run anyway**.
- **Linux** — `.AppImage` (`chmod +x` then run) or install the `.deb` with `sudo dpkg -i …`.

Once installed, the app **auto-updates** from GitHub Releases — you'll get a "Restart to update" prompt when a new version ships.

> These builds aren't code-signed/notarized yet, hence the one-time OS warnings above. Code signing removes them entirely — see [building & releasing](docs/guides/building-and-releasing.md).

## Run from source

```sh
pnpm install
pnpm dev                       # launch the desktop app (HMR)
BRAIN_VAULT=/path/to/vault pnpm dev   # point at a scratch vault
```

The `brain` CLI and `brain-mcp` server live in `packages/cli` and `packages/mcp`; the desktop Settings → Agent access screen installs them for you.

## Documentation

- **[docs/README.md](docs/README.md)** — the documentation index (architecture, data model, ADRs, guides).
- **[AGENTS.md](AGENTS.md)** — the guide for working in this repo (humans and agents).
- **[Building & releasing](docs/guides/building-and-releasing.md)** · **[Agent integration](docs/guides/agent-integration.md)** · **[Contributing](CONTRIBUTING.md)**

## Stack

TypeScript throughout — Electron + React + Vite (desktop), a shared `packages/core` for all vault operations, SQLite (FTS5 + vector embeddings) for the derived index, and CLI/MCP surfaces. Version 0.4.0 introduces [self-improving, local-first agent memory](docs/product/epics/E14-local-agent-memory.md). It includes a [project review inbox and approved recall](docs/guides/agent-integration.md#project-memory). See the [epic index](docs/product/epics/index.md) for release status.

## License

TBD.
