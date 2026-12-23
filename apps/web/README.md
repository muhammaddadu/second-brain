# Marketing site (`@brain/web`)

One-page marketing site for **Second Brain**: Vite + React + Tailwind v4, matching the desktop app’s warm paper brand (light/dark).

**Live:** [https://muhammaddadu.github.io/second-brain/](https://muhammaddadu.github.io/second-brain/)

## Story (keep honest)

The site sells the **shipped** product only:

- Local vault on disk; desktop app for humans; MCP + `brain` CLI for agents
- **Markdown or rich JSON notes** — open an existing `.md` folder and edit it in place, or pick the
  format for new notes and convert either way ([E12](../../docs/product/epics/E12-markdown-vaults.md),
  [ADR 0013](../../docs/adr/0013-per-file-note-format-markdown-vaults.md))
- `RULES.md`, hybrid search, knowledge graph, **multi-hop recall**, databases, wikilinks
- [Living Collections](../../docs/product/epics/E15-living-collections.md) for linked People and Projects notes from up to eight selected senders, with explicit connection and scheduling limits.
- Setup chat with Codex or Claude Code and optional automatic WhatsApp replies for a single direct contact. See the [setup guide](../../docs/guides/agent-integration.md#living-collections).
- Project memory with duplicate detection, owner review and linked lesson updates ([E14](../../docs/product/epics/E14-local-agent-memory.md))

Do **not** market cloud-hosted memory, folderless auto-organisation, or other concepts still parked in [E10](../../docs/product/epics/E10-deeper-memory-semantics.md) until those themes are accepted and shipped.

## Design and verification

The one-page tour follows a sample walking guide through the collection library, setup chat, preview, schedule, editor, Excalidraw, search, graph and Agent memory. The review example shows how approval or rejection changes the lesson available to the next chat. Its state lasts only until reload.

The screenshots under `public/shots` come from the desktop app with synthetic notes. Capture [the library](public/shots/library.webp) and [setup chat](public/shots/question.webp) with a synthetic exchange in the desktop app. Use the [desktop collection test](../desktop/e2e/collections.spec.ts) for the [preview](public/shots/preview.webp) and [schedule](public/shots/installed.webp). Use `BUILD_ENV=production` when building and `BRAIN_NO_VIBRANCY=1` when capturing to keep the sidebar opaque against the lake illustration. Keep paths, accounts and personal material out of captures. The swallow, lake and map are original AI-generated illustrations. The agent example uses three fixed excerpts to show how the four matching options change what a connected client receives. It never reads a visitor’s notes or contacts an AI provider.

The Living Collections example follows Rowan and Cass into two People notes and one shared project. All messages and the walking route are synthetic. The clock advances only on a click. The example never connects to an account, saves messages or starts a schedule. Keep the setup link pointed at [the agent guide](../../docs/guides/agent-integration.md#living-collections). The timeline shows the later message as pending so that advancing the example keeps the button in place at phone widths. Verify that the new distance reaches both Cass’s note and the project, the compass reminder remains, and the next check finds nothing new.

The WhatsApp example uses two sets of approved replies. Switch people to check that the same thank you gets different wording. Try the second thank you and the question for both. The example uses fixed results in the browser and cannot send a message. Keep the provider disclosure and the distinction between choosing a sender for notes and granting permission to reply.

The opening pairs the [Courier swallow](../../assets/brand/README.md) with a direct link to the example and a device-aware download. Nine tour choices form a three-by-three grid on phones. The Replies link crowded the navigation on small laptops, so the compact header now extends to 1,190 pixels. Compare the [sharing image](public/og-card.png) with the first screen and check the primary navigation around that breakpoint.

When changing the page, check both themes and the GitHub Pages base path. At phone widths, check the menu with Escape and Tab, pan the enlarged image with the keyboard, and check that the download list names each architecture. Check the FAQ and the agent example in each state. Reduced motion must leave everything visible. Test without JavaScript and with the GitHub API blocked. Both paths should offer a link to the latest release.

## Commands

```sh
pnpm --filter @brain/web dev      # http://localhost:5173
pnpm --filter @brain/web build   # dist/ for static hosting
pnpm --filter @brain/web preview
```

From the repo root: `pnpm dev:web`.

## Deploy (GitHub Pages)

The site is published by [`.github/workflows/pages.yml`](../../.github/workflows/pages.yml) on every push to `main` that touches `apps/web/**` (or via **Actions → Deploy marketing site → Run workflow**).

One-time repo setup:

1. **Settings → Pages → Build and deployment → Source:** GitHub Actions  
   (or: `gh api -X POST repos/muhammaddadu/second-brain/pages -f build_type=workflow`)
2. Merge/push to `main` (or run the workflow manually).

The workflow builds with `VITE_BASE=/second-brain/` so asset URLs match the project Pages path. Product docs stay in [`docs/`](../../docs/); they are not the Pages source (that would collide with this site).

Local production-shaped build:

```sh
VITE_BASE=/second-brain/ VITE_SITE_URL=https://muhammaddadu.github.io/second-brain \
  pnpm --filter @brain/web build
```

The main download button links to the matching installer in the latest GitHub release. “Another device” opens the full list. Browser detection runs locally. When the browser hides the processor on macOS or Linux, let the visitor choose between builds. A Mac reporting `MacIntel` may have Apple silicon. Phones, tablets, unknown devices and missing builds get the full list. Never substitute another architecture.

Use WebP for illustrations and lossless WebP for screenshots. Keep `icon.png` and the 1200 × 630 `og-card.png` for favicon and sharing compatibility.
