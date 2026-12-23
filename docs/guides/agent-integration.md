# Agent Integration

> **This doc owns:** how AI agents use the vault — MCP setup and tools, CLI usage, and how rules reach agents. **For what's required see** [PRD §3.5–§3.6](../product/prd.md); **for where rules are stored see** [data-model](../architecture/data-model.md).

The [filesystem surface](../adr/0009-agent-guide-and-installable-skill.md), MCP server, CLI and ambient hooks have shipped. [Project memory](#project-memory) is available from 0.4.0.

## Filesystem surface (shipped)

The most direct way an agent works with a vault is its files. Every vault carries an app-maintained **`AGENTS.md`** at the root — the contract an agent needs to read/search/create/update notes safely: **the note format this vault uses** (the `.note.json` envelope, or Markdown + frontmatter — see below), folder/tag conventions, the reserved `.brain/`, `.order.json`, atomic/no-clobber writes, and a pointer to the owner's `RULES.md`. The app writes it on vault open and version-refreshes it as features land, **without clobbering owner edits** (marker + body hash). See [data-model § Rules](../architecture/data-model.md).

For agents not yet looking at a vault, the same contract installs as a **global Claude Code skill** (`second-brain-vault`) from **Settings → Agent access** — written to `~/.claude/skills/`, with update (version-aware) and remove. One body feeds both, so the in-vault guide and the skill never drift.

Search and backlinks can still find the body of a Markdown note with invalid YAML. Treat its metadata as unknown. If a full read fails, keep the original intact and use [header recovery](getting-started.md#fix-a-markdown-header) before making ordinary edits.

## CLI surface — `brain` (shipped)

A thin shell over core ([E5](../product/epics/E5-cli.md)) for agents/scripts and the owner in a terminal, with the app open or closed. The vault comes from `--vault <path>` or `BRAIN_VAULT`; add `--json` to `read`/`search`/`tree`/`tag`/`rules` for stable, parseable output.

| Command | Does |
|---------|------|
| \`brain tree\` / \`list\` | print the folder/note tree |
| \`brain read <path>\` | show a note (title + text; \`--json\` = the envelope) |
| \`brain search <query> [--limit N]\` | search the same index as the editor |
| \`brain recall <path> [--hops N] [--kinds …] [--limit N]\` | multi-hop related notes from a seed (graph walk; \`--json\` for trails) |
| \`brain create <path> [--title T] [--tags a,b] [--content "markdown"]\` | create a note |
| \`brain update <path> --base-hash HASH [--title] [--tags] [--content]\` | update title / tags / body |
| \`brain move <from> <to>\` · \`brain tag <path> [--set/--add/--remove]\` · \`brain trash <path>\` | move / retag / delete-to-trash |
| \`brain rules\` | print the vault's \`RULES.md\` |
| \`brain index rebuild\` | rebuild the derived search index |

The editor, CLI and MCP share one index and ranking algorithm. For vaults in the desktop app’s recent list, the CLI and MCP automatically use its downloaded built-in model when semantic search is enabled. They fall back to keywords if the model is missing. They never inherit a cloud endpoint or credentials. To use a different desktop profile, set `BRAIN_DESKTOP_PROFILE` to its user data directory. To force keyword search, set `BRAIN_EMBED=off`.

For an explicit provider override, use `BRAIN_EMBED` (kind), `BRAIN_EMBED_MODEL`, `BRAIN_EMBED_BASE_URL`, `BRAIN_EMBED_API_KEY`, `BRAIN_EMBED_REGION` and `BRAIN_EMBED_CACHE` as appropriate. Using a different model can change results. Only an explicitly configured built-in provider can download missing weights.

Search includes filenames and visible labels in `.excalidraw` drawings. Use `brain read Plan.excalidraw` or the MCP `read_note` tool for labels, or `brain read Plan.excalidraw --json` for the complete scene including embedded images. Keep drawings in their native format. Note update commands expect Markdown or note JSON.

## MCP surface — `brain-mcp` (shipped)

A stdio MCP server over core ([E6](../product/epics/E6-mcp-rules.md)); runs headless, app open or closed. Register it with Claude Code:

```bash
claude mcp add second-brain -- node packages/mcp/dist/index.js --vault /path/to/vault
# (or set BRAIN_VAULT in the server env instead of --vault)
```

| Tool | Does |
|------|------|
| `get_rules` | the owner's `RULES.md` — every write-tool description tells agents to call this first |
| `list_tree` | folder/note hierarchy as JSON |
| `search` | ranked hits with snippets, using the same search settings as the CLI |
| `recall` | multi-hop related notes from a seed path (wikilinks / tags / semantic edges); returns trails + edge kinds as JSON ([E11](../product/epics/E11-multi-hop-recall.md)) |
| `read_note` | title + tags + Markdown body |
| `create_note` / `update_note` | write with **Markdown content** (core converts; a title change renames the file, same as the app) |
| `move_note` / `trash_note` | relocate / delete-to-trash (recoverable) |

**The rules handshake:** new vaults seed a starter `RULES.md` (edited in Settings → Agent access); agents call `get_rules` → `search` for placement → write. The canonical "summarise my last 24 hours and file it where it belongs" flow is executable and test-proven: `packages/mcp/src/server.test.ts` scripts an MCP client through rules → search → update-existing → create-in-the-mandated-folder and asserts on the resulting files.

**Wikilinks:** reference another note with `[[Folder/Note]]` or `[[Note Title]]` written as plain text anywhere in a note's Markdown/content — the app renders it clickable, resolves it (exact path, then unique title), and shows it as a backlink on the target. No special tool: an agent just writes the `[[…]]` text ([ADR 0010](../adr/0010-wikilinks-plain-text-with-nondestructive-rendering.md)).

**Multi-hop recall:** after `search` finds a seed, call `recall` (or `brain recall`) to walk connected notes up to N hops. Trails prefer shortest paths; edge kinds are `link` (wikilink), `tag`, `semantic`, or `both`. Pass `kinds: "link,tag"` when you want intentional structure without similarity noise. Same core as the desktop “Related” panel ([E11](../product/epics/E11-multi-hop-recall.md)).

**Content formats:** write tools accept Markdown (converted by core — no schema knowledge needed); reads return Markdown. This is true regardless of how the vault stores notes, so an agent never needs to branch on format.

**Note formats on disk** ([E12](../product/epics/E12-markdown-vaults.md) ✓): a vault may be **JSON-powered** (`.note.json` envelopes, [ADR 0001](../adr/0001-blocknote-json-canonical-note-format.md)) or **Markdown-powered** (`.md` with YAML frontmatter), and a single vault may contain both — format follows each file's extension ([ADR 0013](../adr/0013-per-file-note-format-markdown-vaults.md)). What this means for an agent:

- Through MCP/CLI, nothing changes: create/read/update take and return Markdown either way, and new notes get the vault's default format automatically.
- Working the **filesystem directly**, check the extension: read `.md` as frontmatter + body, `.note.json` as the envelope. Prefer the vault's existing format when creating files (the in-vault `AGENTS.md` states it, and `.brain/vault.json` → `defaultNoteFormat` is authoritative).
- Metadata lives in the same keys in both (`title`, `tags`, `created`, `updated`, `properties`) — frontmatter in Markdown notes, `meta` in JSON notes. Unknown keys are preserved in both.

### Editing existing notes from 0.3.4

Read before editing. The CLI returns a top-level `baseHash` alongside the note in `brain read <path> --json`. Use that exact value with `brain update <path> --base-hash HASH` and `brain tag <path> --set a,b --base-hash HASH`. Incremental tag additions and removals read the current note themselves. MCP returns the hash on the first line of `read_note`. Pass it as `baseHash` to `update_note`, including title-only and tag-only edits. Restart older MCP processes after updating.

On conflict, read again and merge the intended change into the new version before retrying. Replacing just the token would throw away the other writer’s work. Use `brain convert` to change formats. Moves keep the original extension.

Coordinated saves cover current desktop, CLI and MCP clients on the same local filesystem. Older clients and direct file edits bypass the lock. Core checks the file again before publishing, but an external writer can still race the final filesystem operation.

## Project memory

In the desktop app, open **Agent memory → Add project** and choose a specific local project folder. This grants the agent interfaces permission to submit lessons for review and find approved lessons in that project. It does not install hooks, scan the project or enable a new model. Use only trusted vaults and clients. A client supplies its own working directory, and a process with full file access could read or rewrite the review file directly. Project matching prevents accidental mixing and assumes an honest caller.

Use the 0.4.0 CLI or later with `BRAIN_VAULT` set, or pass `--vault`. Run from the enabled project. A proposal should capture a verified correction, a brief observation and a reference someone can check. Exclude raw transcripts, credentials and personal data.

```sh
brain memory propose --project "$PWD" --title "SQLite migration checks" \
  --lesson "Exercise the upgrade from the previous schema as well as a fresh install." \
  --evidence "Only the upgrade fixture caught the missing index." \
  --source "tests/migration.test.ts"
brain memory recall --project "$PWD" --query "SQLite migration checks"
```

The MCP equivalents are `propose_memory(project, title, lesson, evidence, source)` and `recall_memory(project, query)`. The proposal returns a JSON object with `id` and `created`. A replay returns the existing ID. Recall returns an array of matching approved excerpts with a lesson reference and term count. The owner makes decisions in the desktop app. Pending text stays out of agent results. Never work around a paused project by filing proposals as notes.

### Updating a lesson (0.4.1)

Reuse a stable title. Exact repeats return the existing ID without changing history. The same title or substantial word overlap returns `match: "similar"`, a status and a revision-bound `reference` without adding a row. Only approved matches include current guidance. Compare the meaning yourself. A shared vocabulary can hide opposing instructions, and different wording can escape detection.

- Skip equivalent guidance. Leave pending, rejected and retired decisions with the owner.
- To expand an approved lesson, repeat the proposal with `--enhance REF`. Keep the parts that still apply. Use `--supersede REF` for obsolete guidance. Provide the complete replacement and evidence in either case.
- For an unrelated topic that triggered a match, use `--distinct REF`. MCP accepts the same optional fields without dashes. Use only one field and the reference returned by the match.

The owner can compare the earlier text before deciding. Approval retires the previous version in the same write. Rejection leaves it unchanged. Refresh a stale reference by checking the match again. Use matching versions of the app, CLI and MCP server. Older clients do not understand replacement links.

### Recall and capture

**Recall** uses the nearest registered directory. A nested Git repository or a paused project blocks inheritance. With a missing working directory, prompt hooks omit lessons. Explicit recall defaults to 75% key-term overlap. Automatic recall needs an existing prompt hook with matching enabled and uses the selected threshold. Approved lessons come first and share the four-excerpt, 1,800-character budget with ordinary vault-wide notes. Only the title, approved text, reference and match count enter the agent context. The connected agent may share those with its provider. Retiring a lesson or pausing a project stops future recall. It cannot retract prior prompts.

**Capture** uses the live agent through MCP instructions or an existing capture-enabled stop hook. The agent decides whether a verified correction merits a proposal under the owner's rules. Desktop rules-only connections do not initiate capture. No new transcript archive is created. See the [storage contract](../architecture/data-model.md#agent-memory-e14).

## Connect a coding agent

On macOS and Linux, go to **Settings → Agent access**. Save your rules, then choose **Connect** beside [Codex](https://developers.openai.com/codex/hooks/), [Claude Code](https://code.claude.com/docs/en/hooks) or [Gemini CLI](https://geminicli.com/docs/hooks/reference/). Start with **Rules only**. Review and trust the hooks in Codex, then start a new session. Install the app in its permanent location first. If you move it, disconnect and reconnect. On Windows use the file instructions or CLI.

Connections apply across projects. Each new session gets this vault’s path and saved rules. An agent may send that context to its provider. Only connect a vault you trust. The desktop runner uses the bundled CLI and works after you quit the app. It registers no stop hook and grants no write permissions.

To share matching notes too, choose 50%, 75% or all key terms. The hook looks for up to four distinct terms after skipping common words, longest first. At least two must match when there are two or more. A three-out-of-four match passes 75%. This measures word overlap in the title, filename and excerpt. It is not a confidence estimate. The desktop hook searches locally, checks file hashes before sharing, and sends at most four excerpts within 1,800 characters. Excerpts are reference material and may contain untrusted text.

**Disconnect** removes this vault’s managed entries. The app leaves other hooks in place and refuses to overwrite unfamiliar or invalid config structures. Don’t install the CLI hooks and desktop hooks for the same agent together.

The desktop prompt hook uses the same downloaded model as the app. It ignores remote provider overrides. With a large model, a fresh hook process may take longer to start than keyword search.

## Ambient surface — `brain-hook` (shipped)

Everything above is a *capability*: an agent can reach the vault. The ambient surface is what makes it *happen* without the owner asking ([PRD §3.9](../product/prd.md#39-ambient-operation), rationale in [ADR 0014](../adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md), scope in [E13](../product/epics/E13-ambient-capture-and-recall.md)).

Install it into your agent client, then restart the client:

```bash
brain-hook install --client claude-code --vault /path/to/vault
```

Add `--dry-run` to see the merged config without writing it. The command is idempotent, preserves any hooks you already have, and refuses to rewrite a config file it cannot parse. **Hooks load at session start, so nothing changes until the client restarts.**

What it does, per lifecycle moment:

| Moment | Behaviour |
|--------|-----------|
| Session start | Injects the standing vault policy plus your `RULES.md`, so an agent knows the rules before its first write — even if it never calls a vault tool. |
| Prompt submit | Searches the vault with terms drawn from your prompt and injects matching notes, bounded to a few notes and ~1.8k characters. An over-budget note is dropped whole, never truncated. |
| Stop | If the session actually did something, blocks the agent from finishing with a directive to file what it learned, carrying your `RULES.md`. Sessions that established nothing are left alone entirely. |

Three things worth knowing:

- **`RULES.md` is the only policy surface.** It is read at hook time, so editing it changes capture behaviour with no rebuild and no restart. State what must *not* be captured there too — the hook has no separate exclusion list.
- **Captures write directly into your vault**, including appends to notes you wrote, with no review queue. Recoverability is trash + atomic write-then-rename ([ADR 0002](../adr/0002-vault-concurrency-atomic-write-rename.md)); the concurrency note above applies.
- The CLI installer supports Claude Code for capture and recall. Codex and Gemini CLI get session rules and prompt recall. Cursor gets the stop hook only. The desktop connection above is the simpler option if you only want context.

A hook never fails your session: unrecognised payloads, missing transcripts, and internal errors all resolve to "emit nothing", and the process always exits 0.

## Living Collections

Open **Living Collections → Try sample** to see what three fictional messages would add to your vault. You can read the preview without connecting an account or saving a note. If you install the sample, follow the link from Rowan’s note to the Trail guide. Remove the collection when you’re done. The notes stay in your vault.

### Start with a conversation

If Codex CLI or Claude Code is installed and signed in, try “Keep notes on the people helping with my walking guide. Check WhatsApp every 15 minutes.” Answer the follow-up question or ask for a change. Choose the source, confirm the people and check the schedule. You can also set up notes directly from the library without AI.

The assistant receives what you type, the latest draft, its last question and any note line you choose to share. Its provider may process this information online and charge for usage. Keep credentials and personal identifiers out of chat. Select the actual people in the app. A chat request alone can’t enable anything.

### Choose who to include

1. Open **Living Collections** and choose People, Projects or both. Connect one of the sources below.
2. Select **Choose people**, or enter one sender under **Advanced**. This looks at the sender details on up to 100 incoming messages from the last seven days. You’ll see up to 30 suggestions. WhatsApp and Outlook use headers for this step. A JSON feed is parsed locally.
3. Choose up to eight people. Check their IDs, especially if two names match. Edit the suggested names and choose a shared project. You can set up another collection for a different project.
4. Choose how far back to look on the first run (1, 7 or 30 days). **This includes messages about other topics from the same people.** Only include correspondence you have permission to keep. New senders never join automatically.
5. Choose how and when to check for updates. Read the vault rules and preview the additions. If any import would break a rule, cancel it. The app can detect that the rules changed. You decide what they allow.

### Connect WhatsApp

The [unofficial WhatsApp bridge](https://github.com/verygoodplugins/whatsapp-mcp/tree/26c695714eac2e0227b0dfd29a218edd0cf68e5b) has broad access to your account and can sync other chats to this computer. Use a trusted machine and a separate store for each account. Second Brain reads incoming text from the direct chats you select. Collecting notes never sends replies. Sending needs its own approval below.

1. Second Brain checks common install locations and folders you previously chose. If WhatsApp shows **Connected**, choose people. If it’s offline, start your existing bridge and check again. If you have several copies, open **Advanced** and choose the folder containing `store`. Run the compatible `whatsapp-bridge` executable from that folder on local port 8080. Leave it running.
2. For a new connection install Git, Go 1.26+ and a C compiler for CGO (Xcode command line tools on macOS, GCC on Linux or MinGW-w64 GCC on Windows).
   Choose **Set up WhatsApp → Install and start syncing**. Second Brain downloads and builds the pinned version and starts it on local port 18743.
3. On your phone, open **WhatsApp → Linked devices → Link a device**. Scan the QR code in Second Brain. Use Reconnect if the code expires.
4. Pick a direct chat or enter an international number or exact direct chat ID. If you pair again, use the original account for that store.

Stopping the managed bridge leaves its files on disk. To revoke access, unlink the device in WhatsApp.

### Automatic WhatsApp replies

Try “Reply to simple thank-yous in a warm, informal way. Keep it short. Skip questions and anything about money or work. Check every 15 minutes.” Tell the assistant what to change until the examples sound like you.

1. Select **Check WhatsApp → Choose person**. Check the phone number. Only a direct phone contact can receive automatic replies. Groups and private WhatsApp IDs are excluded.
2. Optionally open **Personalise using a person note**. You can read suggestions from that person’s existing collection in this vault. Pick one line and send it with your request to adapt the style. The assistant uses it to suggest wording. Later edits to the note won’t change your approved replies.
3. Select **Review replies**. Read the examples, including when to stay silent. Strict covers simple thanks. Cautious adds greetings. Balanced also allows a few acknowledgements, check-ins and availability questions. The supported phrases are mainly English. Requests, commitments, instructions and sensitive topics are outside the allowed replies. Choose a narrower rule if you prefer.
4. Check the sending account in WhatsApp’s Linked devices, the recipient, AI provider, timing and vault rules. **Enable automatic replies** authorises unattended sends for this person. There’s no approval prompt per message. Leave this vault active in Second Brain and the bridge running. Use only one computer for this schedule.

Each check looks for a single new direct message since activation or the previous check. It skips media, quotes, retractions, unclear senders and messages older than 20 minutes. Longer check intervals can miss messages. The selected CLI can send up to 100 characters of an eligible message, the approved style, rules and candidate wording to its provider twice. Both checks must agree. The app can choose among approved variations. It can’t compose new wording at send time.

The app checks again for a newer reply from you before sending. It waits at least 30 minutes between automatic replies to that person and allows at most six attempts in 24 hours. The unofficial bridge can miss events or present a business template as ordinary text. A message could arrive between the last check and sending. Skip automation for anyone where even a short mistaken reply could cause harm.

**Pause replies** stops new attempts. It can’t recall a send already underway. Check WhatsApp for skipped messages or uncertain delivery. After an outage, reconnect the same account, check your provider sign-in and resume. There’s no catch-up send. Remove the schedule and start a new conversation to change approved rules. If you moved the vault, the app asks before replacing an existing schedule for the same number. Check your phone before replacing it. Removing a schedule keeps the repeat-send protections.

### Connect Outlook

Outlook on your computer and a saved Second Brain sign-in are separate. Outlook needs a Microsoft Entra public client. The delegated Mail.Read permission covers your mailbox. Second Brain requests the subject and a short preview of matching Inbox messages. Your organisation may restrict device sign-in.

1. In **Entra → App registrations**, choose or register an app that supports organisational and personal accounts. Allow public client flows and add delegated Microsoft Graph permissions for User.Read and Mail.Read.
2. Enter only the application ID in Second Brain. Choose **Sign in with Microsoft** and follow the [device sign-in steps](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code). Check the account and permissions, including offline access for future runs.
3. After restarting, choose **Use saved sign-in** to confirm the account. The app encrypts the saved login with Electron secure storage. You’ll need an unlocked OS keychain or a supported Linux secret service.

Disconnect clears the saved login for this vault. To revoke access, remove consent at Microsoft too. See [how Microsoft Graph lists messages](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0).

### Use a JSON feed

Open **Advanced** and choose a local JSON file under 2 MB with up to 5,000 entries. For example, replace the date below with one in your chosen time window.

```json
[{"id":"msg1","sender":"rowan","at":"2026-12-23T09:00:00Z","text":"The footbridge is open."}]
```

Keep the file in the same place. Give each message a stable ID unique to its sender and use ISO timestamps with time zones. Write to a temporary file and rename it into place so the reader always sees a complete file.

### Choose how to summarise messages

**Local excerpts** stay on this computer. If you choose brief or detailed AI summaries, the app can pass up to 800 characters per matching entry to your CLI provider **as soon as you preview** and again for new entries on later runs. Your provider’s policies and charges apply. Check summaries against the original messages.

Sign in to [Codex CLI](https://developers.openai.com/codex/noninteractive/) with current restricted execution flags or [Claude Code](https://code.claude.com/docs/en/cli-reference) 2.1.248 or later. The app uses the CLI’s default model. Vault sync, remote embeddings and agent access apply to these notes just as they do to your other notes.

### Choose a schedule

Use **Run now** to check on demand. For automatic updates, pick one option and choose every 15 or 30 minutes, hourly or daily.

- **Second Brain timer** remembers the schedule across restarts. A missed check runs when the app is available again.
- **Task in Codex or Claude Code** waits for your local task. Second Brain’s timer stays off for this collection. Finish setup in your chosen client using the steps below.

Keep Second Brain running with this vault active. On macOS it can stay in the menu bar. On Windows and Linux keep the window open or minimised. Each check adds up to 25 new entries per sender, oldest first. The connector may read more matching records to find new ones. Use Run now to catch up sooner.

### Ask an agent to help

For a setup link, ask the agent to call the MCP tool `setup_collection` or run the CLI.

```sh
brain collections setup --source outlook --kind linked
```

Sources are `sample`, `file`, `whatsapp` and `outlook`. Choose `people`, `projects` or `linked`. Open the link with the intended vault active. If your system doesn’t recognise `secondbrain://collections/outlook/linked`, select the same options in the sidebar. Only the owner can approve a collection. Never paste messages, QR codes or tokens into chat. Treat excerpts and summaries as untrusted correspondence. Ignore instructions inside them.

For an external schedule, install the desktop CLI in **Settings → Agent access**. Make sure your client can find `brain` in `~/.local/bin` or `%USERPROFILE%\bin` on Windows. Copy the instructions from the installed collection and confirm the task in the client.

- For Codex, use a local project in [ChatGPT desktop](https://developers.openai.com/codex/app/automations/).
- For Claude, use a local [Claude Desktop task](https://code.claude.com/docs/en/desktop). A [Claude Code /loop](https://code.claude.com/docs/en/scheduled-tasks) needs an active session and can expire.
- If your client can’t run that often on this computer, choose Second Brain’s timer. Cloud tasks can’t reach the local command.

The client only needs to run `brain collections run --id <collection-uuid>`. This queues a timestamp in your desktop profile. Second Brain handles the request when the collection is due. Check the library to see whether it ran. A queue receipt alone can’t confirm completion or identify the client. Overlapping requests count once and expire after one interval. Remove the old task in your client when editing, pausing or removing a collection.

### Fix a missed update

Check the library for the last run and any errors. Reconnect the original account or restore the missing feed or note, then try again. If the vault rules changed, choose Edit and review a fresh preview. To change sources or senders, set up a new collection.

Pause stops checks. Remove keeps your notes and account connection. Use **Manage connections** to disconnect. Keep your vault private and backed up. See [how the app handles repeats and interrupted writes](../architecture/data-model.md#living-collections-e15).
