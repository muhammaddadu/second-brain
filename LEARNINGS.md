# LEARNINGS.md

Append-only log of mistakes made in this project and how they were corrected. Review before starting work; append when you make and fix a mistake (format in `AGENTS.md` → Learnings Protocol). Never rewrite or delete entries.

<!-- EXAMPLE FORMAT (keep as reference until the first real entry):

## Docs went stale within the same session (YYYY-MM-DD)

**What went wrong:** A doc still described the old tooling after the change had landed.
**Why:** The doc was written before the change and not revisited when it landed.
**Fix / Correct approach:** Update docs in the same change as the code they describe; before finishing any change, grep the docs for claims it invalidates.

-->

## E2E tests shared one Electron window and leaked UI state (2026-07-09)

**What went wrong:** In the desktop Playwright suite, tests reuse a single launched app (one `beforeAll`). A later test did `getByRole('button', {name: 'Diagrams'}).click()` to expand a folder, but a previous test had already expanded it — so the click *collapsed* it and the note underneath was gone, failing the test.
**Why:** Folder expand/collapse is renderer session state that persists across tests in the same window; treating a folder click as "expand" assumed a fresh UI each test.
**Fix / Correct approach:** Made navigation idempotent — an `openNote(folder, note)` helper that expands only when `aria-expanded !== 'true'`. When desktop E2E shares one app instance, never assume UI state resets between tests; drive toward the desired state (check-then-act) rather than toggling.

## Default vault location was ~/Documents — an iCloud-synced folder (2026-07-09)

**What went wrong:** The first-run "create a new vault" default was `~/Documents/Second Brain`. On macOS with iCloud "Desktop & Documents" sync enabled, the cloud daemon would fight the app's atomic write-then-rename + watcher (ADR 0002), could evict files to `.icloud` placeholder stubs, and would sync the SQLite index/WAL (E4) — a corruption risk. The owner caught it before real use.
**Why:** `~/Documents` felt like the conventional home for user documents, without accounting for cloud-sync side effects on a files-first, watcher-driven, local-index app.
**Fix / Correct approach:** Default new vaults to the home root (`~/Second Brain`, via `app.getPath('home')`), which isn't iCloud-synced by default; owners can still pick any folder. Rationale documented in `ux/index.md` and the `suggestedNewVaultPath` comment. General rule: for a files-first app with a live watcher and an on-disk index, never default storage into a cloud-synced location (Documents/Desktop/OneDrive/Dropbox); prefer a non-synced path and let the user opt in.

## Mermaid leaked a "Syntax error" bomb element into `document.body` (2026-07-09)

**What went wrong:** Rendering an invalid Mermaid diagram left a stray "Syntax error in text / mermaid version …" element floating over the whole app; repeated failed renders accumulated more.
**Why:** `mermaid.render(id, source)` appends a temporary container (`d${id}`) to `document.body` to measure/lay out the SVG, and removes it on success — but on a parse error it throws *before* the cleanup, orphaning the element. Our renderer caught the error but never removed the leftover node.
**Fix / Correct approach:** Clean up in a `finally` after `mermaid.render` — remove `document.getElementById('d'+id)` and `getElementById(id)` regardless of success/failure. E2E now asserts no `[id^="dbrain-mermaid"]` element survives a failed render. General rule: when a third-party lib mutates the global DOM as a side effect, assume its error path skips its own cleanup and reclaim the nodes yourself.

## Drag-to-move never fired because a guard read a ref that had just been nulled (2026-07-09)

**What went wrong:** Dropping a note/folder onto a target did nothing — `move()` was never called, with no error.
**Why:** `dropInto()` set `draggingRef.current = null` (drag-end cleanup) *before* calling `canDropInto(target)`, and `canDropInto` re-read the dragged node from that same ref — so it always saw `null` and returned `false`. The local `dragged` variable held the value, but the guard ignored it.
**Fix / Correct approach:** Pass the dragged node into `canDropInto(dragged, target)` explicitly instead of reading the ref inside it; null the ref only after the decision. General rule: a predicate must take its inputs as parameters, not re-read mutable state the caller is in the middle of tearing down.

## Position-aware drop E2E fired the wrong intent because dispatched drop events had no clientY (2026-07-09)

**What went wrong:** After making the folder-tree drop position-aware (row middle = move-into, edges = reorder), the "drag into folder" E2E started failing — the drop landed as a *reorder* instead of a *move*.
**Why:** The tree computes intent from the pointer's vertical fraction of the target row (`(clientY - rect.top) / rect.height`). The E2E dispatched `drop` via `dispatchEvent` without a `clientY`, so it defaulted to `0`; with a row ~100px down the sidebar that yields a large *negative* fraction, which read as "top edge" → reorder-before. It looked like a code bug but was a test that didn't supply the coordinate the feature depends on.
**Fix / Correct approach:** For synthetic HTML5-DnD tests of position-aware drops, get the target's `boundingBox()` and pass an explicit `clientY` (row middle for into, `y + height*0.1` for before) to both `dragover` and `drop`. General rule: when behavior depends on pointer coordinates, a `dispatchEvent` test must set them — an omitted `clientY`/`clientX` is `0`, not "the middle".

## App hung on "Opening…" — bundled Electron main couldn't resolve the WASM SQLite module (2026-07-09)

**What went wrong:** After wiring the E4 search index into the main process, the built app stuck forever on the "Opening…" loading screen (worked fine in unit tests).
**Why:** `activateVault` opens the index, which does `createRequire(import.meta.url)('node-sqlite3-wasm')`. electron-vite **bundles** `packages/core` into `out/main/index.js`, so at runtime that require resolved from `apps/desktop/out/main/…` — where `node-sqlite3-wasm` (a dependency of *core*, symlinked only into `packages/core/node_modules`) was not reachable. The require threw, `activateVault` rejected, the `startup` IPC never resolved, and the renderer sat on its loading phase. Unit tests passed because there core runs from its own `node_modules`.
**Fix / Correct approach:** Add `node-sqlite3-wasm` as a **direct dependency of `apps/desktop`** (so pnpm symlinks it where the built main can resolve it) and mark it `external` in the electron-vite main `rollupOptions` (so the `.wasm` loads from `node_modules` at runtime instead of being bundled — same "don't bundle a Node-native lib into main" lesson as jsdom). General rule: when core is bundled into the Electron main, core's *runtime* deps (especially native/WASM ones loaded via `require`) must be resolvable and external from the app's perspective — verify with an actual built-app run/E2E, not just unit tests.

## Indexing 1000 notes took ~50s — missing a bulk transaction (2026-07-09)

**What went wrong:** The E4 1000-note perf test passed on *search* (<1 ms) but the test spent ~53s building the index — meaning the app would take ~50s to index a large vault on first open.
**Why:** `rebuildIndex`/`syncIndex` reindexed notes in a plain loop, so every `INSERT` was its own auto-committed transaction (a WAL fsync per statement × thousands of chunk/FTS inserts). SQLite is slow when each write commits separately.
**Fix / Correct approach:** Added `SearchIndex.transaction(fn)` (BEGIN … COMMIT, ROLLBACK on throw) and wrapped the bulk (re)index loops in it — one commit for the whole pass. Build time dropped from ~53s to ~0.4s. General rule: any loop doing many SQLite writes must run inside a single transaction; a "slow setup, fast query" perf test is a real signal, not just test overhead — the slow half is the app's indexing path.

## The jsdom-in-main crash came back through a new import path (2026-07-09)

**What went wrong:** Adding file import (`importFileAsNote`, statically importing core's `markdownToBlocks`) to the Electron main process made the built app fail to boot: `Cannot find module './xhr-sync-worker.js'` — the same jsdom failure recorded at E7.
**Why:** Main had always *avoided* importing core's Markdown conversion (the barrel export was tree-shaken away), so the constraint was invisible. The new feature pulled `@blocknote/server-util` → jsdom into the main bundle, and jsdom's relative `require` breaks once bundled. E2E caught it (all launches timed out at beforeAll).
**Fix / Correct approach:** Mark `@blocknote/server-util` external in the electron-vite main build and add it as a direct desktop dependency — same recipe as node-sqlite3-wasm/transformers/mammoth/pdf-parse. General rule: any core dependency that must load from `node_modules` at runtime (native, WASM, or relative-require-dependent like jsdom) goes on the main-build `external` list the moment main starts importing a core module that touches it; a boot-time E2E is the tripwire.

## v0.1.0 release assets split across two duplicate draft releases (2026-07-10)

**What went wrong:** The release matrix (`macos`/`windows`/`ubuntu`) each ran `electron-builder --publish always`, and the run produced **two** draft releases both tagged `v0.1.0` — one holding the Linux assets, the other holding mac + Windows + all the `latest*.yml` update manifests. Users could only download one platform, and auto-update was broken (its `latest*.yml` files were scattered across both drafts).
**Why:** electron-builder's GitHub publisher looks for an existing draft matching the tag and reuses it — but the three matrix jobs start concurrently, each finds no draft yet, and each creates its own. Classic check-then-create race with no shared lock.
**Fix / Correct approach:** Added a `prepare` job that runs first (`needs: prepare` on `build`) and creates the draft exactly once via `gh release create --draft` (idempotent: skips if the tag's release already exists). Every matrix job then finds and reuses that single draft. For the already-published v0.1.0, consolidated by downloading the Linux assets and re-uploading them onto the fuller draft, then deleting the duplicate. General rule: when a fan-out matrix all publishes to one shared target keyed by a name/tag, pre-create the target in a single upstream job — don't rely on each parallel job to create-if-missing.

## Watcher "live" tests flaky in CI — native FS events, not a timing sleep (2026-07-10)

**What went wrong:** `watcher.test.ts > watchVault (live) > emits an event…` passed locally but intermittently failed in GitHub CI (timed out waiting for the change event). First fix — replacing a fixed 300ms attach sleep with an awaited chokidar `ready` promise — was a real improvement (and ~10× faster) but did **not** stop the CI failures.
**Why:** The remaining flakiness wasn't a timing race at all: CI's containerized filesystem doesn't reliably deliver native inotify/fsevents to chokidar, so the `add` event for the atomically-renamed note sometimes never arrived within the timeout. No amount of waiting fixes a missing event.
**Fix / Correct approach:** Added an opt-in `usePolling` option to `watchVault` (a genuine production fallback for network/virtual mounts, which have the same problem) and enabled it in the two live tests. Polling exercises the same forwarding + reserved-path filtering with a dependable event source. General rule: when a test depends on OS-level filesystem notifications, "flaky only in CI" points at the event source (native watchers are unreliable in containers/networked FS), not at your sleeps — switch the integration test to polling rather than piling on timeout.

## macOS "app is damaged and can't be opened" = unsigned/un-notarized, not corrupt (2026-07-10)

**What went wrong:** A freshly built `.dmg`, installed after downloading, showed "'Second Brain' is damaged and can't be opened. You should move it to the Bin." The instinct is a broken build; it wasn't — the DMG was fine.
**Why:** The build was unsigned (signing is credential-gated in `electron-builder.config.cjs`, and no cert was set). A downloaded file carries the `com.apple.quarantine` attribute, and on Apple Silicon Gatekeeper can't verify an app without a valid Developer ID signature **and** an Apple notarization ticket — so instead of the Intel-era "unidentified developer" prompt it shows the blunt "is damaged" message. Signing *alone* is not enough; notarization is the part that clears the download block.
**Fix / Correct approach:** For local testing, strip quarantine: `xattr -dr com.apple.quarantine "/Applications/Second Brain.app"`. For distribution, sign with a Developer ID Application cert **and** notarize — added explicit `notarize` config (gated on `CSC_LINK` + `APPLE_TEAM_ID`, `notarize: false` otherwise so unsigned builds don't try) and documented cert creation + verification (`spctl`/`stapler`) in `docs/guides/building-and-releasing.md`. Rule: "damaged and can't be opened" on a downloaded Mac app almost always means missing signature/notarization, not a corrupt file.

## CI Ruby version must match the committed Gemfile.lock (2026-07-10)

**What went wrong:** The first signed release (`v0.1.1`) failed in CI at "Set up Ruby": `bundle install` errored with "CFPropertyList-3.0.9 requires ruby version < 3.2, which is incompatible with the current version, 3.3.11", plus a platform-normalization complaint. Linux/Windows built fine; only macOS (the only job that installs fastlane) broke.
**Why:** The `Gemfile.lock` was generated locally on Ruby 3.1.4, which resolved `CFPropertyList` to 3.0.9 (a version pinned to Ruby < 3.2, pulled in transitively by fastlane). The release workflow requested Ruby **3.3**, so bundler in deployment/frozen mode tried to honor a lockfile whose gems can't run on 3.3. The lockfile also only listed the over-specific `arm64-darwin-24` platform, not generic `arm64-darwin`, so it wouldn't match an arbitrary macOS runner.
**Fix / Correct approach:** Pin CI `ruby-version` to the same major.minor as the lockfile was generated with (**3.1**), and add generic platforms via `bundle lock --add-platform arm64-darwin x86_64-darwin`. General rule: a committed `Gemfile.lock` couples you to a Ruby line — the CI Ruby and the lockfile's Ruby must move together, and the lockfile must carry a generic platform, or a frozen `bundle install` fails only on the OS that needs it.

## electron-builder 26.x: mac.notarize must be a boolean, not an object (2026-07-10)

**What went wrong:** After fixing the Ruby issue, the macOS release job reached electron-builder and failed schema validation: "configuration.mac.notarize should be a boolean". The config set `notarize: { teamId }`.
**Why:** In electron-builder 26.15.3 the `mac.notarize` option is a boolean; the notarization credentials (including the team) are read from the environment (`APPLE_API_KEY`/`APPLE_API_KEY_ID`/`APPLE_API_ISSUER`/`APPLE_TEAM_ID`), not from a config object. The object form belongs to older/other docs and fails the current schema.
**Fix / Correct approach:** Use `notarize: true` and supply `APPLE_TEAM_ID` (and the API-key vars) via env. General rule: electron-builder's notarize config shape is version-specific — validate config changes with a local `electron-builder --mac --dir` (schema validation runs before packaging, catches it in ~1 min) instead of discovering it in a multi-minute CI job.

## A format seam is only real if every reader goes through it (2026-07-28)

**What went wrong:** Adding the Markdown note format (E12/ADR 0013) meant note I/O had to dispatch on each file's extension. `readNote`/`writeNote` were converted to the new `note-format` registry and every core test passed — but `search.ts`'s `reindexNote` still called `parseNote` directly on the raw file bytes. Every `.md` note therefore failed to index with "note is not valid JSON", logged and swallowed by `reindexSafely`, so a Markdown vault silently had *nothing* searchable. The only reason it surfaced was a test written specifically to prove the "search/graph/recall are format-blind" claim in the capability matrix.
**Why:** The seam was introduced at the layer I was editing (the vault module) without auditing every *other* reader of note files. `search.ts` bypassed the vault layer on purpose — it reads bytes itself to hash them for the incremental-skip gate — and that shortcut also skipped the new parse dispatch. Errors being swallowed per-note (correct behaviour for one corrupt file) hid a whole-format failure.
**Fix / Correct approach:** `reindexNote` now parses via `noteFormatForPath(relPath).parse(raw)` (hashing still on raw bytes, so the skip gate is format-independent). When introducing a dispatch seam for something previously handled by one hardcoded implementation, `grep` for every call site of the *old* primitive (here `parseNote`/`serializeNote`) rather than only the module being changed — and write the test that asserts the layering claim, not just the new feature's happy path. Beware swallow-and-continue error handling: it turns a systematic failure into an invisible one, so a test must assert the positive outcome (results found), never just "no throw".

## Making `.md` a note extension turned every project folder into a 1000-note vault (2026-07-28)

**What went wrong:** After E12 shipped Markdown vaults, opening a real folder of Markdown froze the app — the window painted but nothing responded to clicks. The E2E that "proved" the feature used a folder with two `.md` files, so it passed happily.
**Why:** Two compounding causes, both from the same blind spot — a JSON vault only ever contained notes the app itself created, so the tree walk never had to care what else was in the folder. Once `.md` was a note extension, *every* Markdown file became a note. (1) `listTree` recursed into everything except `.brain`, so on this very repo it reported **1142 notes, 1090 of them inside `node_modules`** (a JS project can have 10× that), and the watcher pointed chokidar recursively at `.git` and `node_modules`. (2) Every full-vault scan — the search index *and* `collectVaultLinks`, which runs on **each note open** for backlinks — parsed each note through the Markdown→blocks converter: measured at 1.5 s to index and 1.3 s to link-scan 1000 notes, all of it blocking the Electron main process, so each click stalled for seconds.
**Fix / Correct approach:** (1) One shared `isIgnoredDirName` in `paths.ts` — any dot-directory plus `node_modules`/`vendor`/`target`/`__pycache__`/`venv` — used by the tree walk, the watcher, and format detection, so they can't disagree. On this repo: 1142 notes → 46, 941 ms → 53 ms. (2) Gave the note-format registry a cheap `readText` (metadata + plain text, no block document): JSON extracts from blocks, Markdown does YAML + a regex strip that deliberately leaves `[[wikilinks]]` intact. Indexing 1000 Markdown notes went 1525 ms → 286 ms and the link scan 1301 ms → 302 ms, both now on par with JSON, guarded by a perf test.
**General rules:** (a) When widening what counts as "our" file type to a *common* extension, the question is no longer "can we parse it" but "what else in a user's folder now matches" — enumerate the neighbours (`node_modules`, `.git`, tool config) before shipping. (b) Fixture size is part of test coverage: a 2-file fixture cannot catch an O(n) main-thread stall, so any feature that reads the whole vault needs a perf test at realistic scale, not just a correctness test at toy scale. (c) A path that runs per *user action* (backlinks on note open) must be measured per action, not just once at startup.

## Hiding a path from the tree is not the same as refusing to touch it (2026-07-28)

**What went wrong:** After ignoring non-content directories in the tree walk, `.git` disappeared from the sidebar — so it looked handled. It wasn't: `readNote(vault, '.git/hooks/notes.md')` still read the file, and `createNote(vault, '.git/planted.md')` still **wrote inside the repository's internals**. Every surface inherited the hole (`brain create .git/x.md`, an MCP `create_note`, any agent), and a stray write into `.git` can corrupt a repo.
**Why:** The ignore rule was added where the symptom was (the walk that was listing thousands of files), not at the boundary that decides what core may touch. `resolveInVault` — the actual trust boundary for caller-supplied paths — still only rejected `.brain`. Visibility and permission are different concerns, and fixing the visible one made the invisible one *harder* to notice.
**Fix / Correct approach:** Enforce the same predicate at the boundary: `resolveInVault` now rejects any path inside an ignored directory, so read, write, create, move, rename, and trash all refuse it. `.git` is also named explicitly in the ignore list rather than relying on the "starts with a dot" rule, so relaxing that heuristic later can't silently re-expose it. **General rule:** when you exclude something from a listing, ask separately whether a caller can still reach it by naming it directly — the walk protects the UI, the path resolver protects the data. Test the negative case at the API, not just the absence in the tree.

## "Slow scrolling" was a watcher event storm, not rendering (2026-07-28)

**What went wrong:** Scrolling a large Markdown note in the app was reported as terrible. The obvious hypotheses — too many blocks, expensive CSS, a scroll handler — were all wrong. Measured in the packaged build with real wheel events, a 1600-block note scrolled at a steady 8.3 ms/frame with **zero** dropped frames, in both Markdown and JSON.
**Why:** The jank wasn't in the render path at all. The vault was a git repo with a live agent session, and (pre-fix) the watcher covered `.git` and `.claude`. Every write there produced a change event; the renderer coalesces those into a full `listTree` refresh every 150 ms — and that walk, still descending into `.git`/`node_modules`, took ~1 s. So the main process was re-walking the vault continuously while the user scrolled. Confirmed after the ignore fix: 1200 files written into `.git`/`.claude` now produce **0** renderer events and scrolling stays smooth.
**Fix / Correct approach:** The ignore rule fixed it (watcher and walk both). Separately, hard-wrapped Markdown was rendering with mid-sentence breaks and indented orphan list continuations — fixed by reflowing the source before conversion (`unwrapHardBreaks`). **General rules:** (a) "It feels slow while I do X" does not mean X is expensive — measure X in isolation first; here the render path was innocent and the cost was background work triggered by an unrelated source. (b) When measuring a UI complaint, reproduce in the build the user is running: this app was a `pnpm dev` build, where unminified React and HMR add their own overhead on top. (c) A debounce bounds how *often* work runs, not how *long* it takes — a 150 ms debounce around a 1 s walk is still a permanently busy main process.

## The same missing SQLite transaction, in the other indexing loop (2026-07-28)

**What went wrong:** Opening a 521-note Markdown vault froze the app with "Indexing 64/521" stuck in the header. The obvious suspect was on-device inference in the Electron main process, so that got measured first: 14 ms/chunk with the event loop free — innocent. Swapping in an *instant* fake embedder still took **26 seconds for 521 chunks**, which located the real cost: `embedPending` called `index.setEmbedding` per chunk outside a transaction, so every vector cost a WAL commit and fsync. Wrapping each page in `index.transaction` took it to **461 ms — 57× faster**.
**Why:** This is the *same defect* already recorded at E4 ("Indexing 1000 notes took ~50s — missing a bulk transaction"), fixed then in `rebuildIndex`/`syncIndex` but never applied to the embedding pass next door. The earlier entry generalised to "any loop doing many SQLite writes must run inside a single transaction" — and the codebase still had one that didn't. It stayed hidden because vaults used to be small and app-created; a 521-note folder was the first time the pass ran at scale. Progress reporting made it worse: pages were 64 chunks while the on-device adapter batches 16, so the counter sat at "64/521" for a minute and looked hung rather than slow.
**Fix / Correct approach:** One transaction per page; page size now respects `provider.maxBatch()` so progress moves 4× more often; a yield between pages so queued IPC is served. Regression test embeds 400 chunks and fails if it takes >8 s (fixed cost is ~0.4 s). **General rules:** (a) When a LEARNINGS entry generalises to a rule, grep for every other place that breaks it *then* — "fixed where I found it" leaves siblings. (b) Measure the suspect you *doubt*, not the one you suspect: substituting an instant fake for the expensive-looking component is the fastest way to find out it wasn't the problem. (c) A progress counter whose step is coarser than its work makes slow look like hung — size the step to the batch.

## Wrote a third-party contract detail into an ADR from inference, not from the source (2026-07-31)

**What went wrong:** [ADR 0014](docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md) was drafted stating that "the hook payload for `Stop` and `SessionEnd` carries a `transcript_path`". That framing was inferred from which events *needed* a transcript for the design to work, not read from any spec. Checking the official `plugin-dev` `hook-development` skill afterwards showed `transcript_path` is a **common field on every hook event**, alongside `session_id`, `cwd`, `permission_mode`, and `hook_event_name`. The same pass turned up two further facts the draft had missed entirely: Claude Code supports `"type": "prompt"` hooks (the hook body *is* an LLM prompt, no external process — a genuine option the ADR had not considered, now recorded as option 6), and hooks load at session start, so installing them has no effect until the client restarts.
**Why:** Two evidence standards got blurred. Serena's behaviour was established properly — its installed source was read, and `grep -c transcript hooks.py` returned `0`. The *client's* payload contract was then filled in around that reading by plausibility, because it felt like the same investigation. It was not: reading how one consumer uses an API tells you nothing about the API's full surface, and a consumer that ignores a field leaves no trace of it.
**Fix / Correct approach:** Corrected the ADR before it was accepted (legitimate — the append-only rule protects *accepted* records, which is a reason to get facts right while a record is still `proposed`, not a reason to relax). **General rules:** (a) When an ADR asserts a third-party contract, the citation is the provider's own spec, not a consumer's usage of it — and name the source in the ADR so the next reader can re-verify instead of re-inferring. (b) An option you did not know existed cannot be rejected; before writing "Options Considered" for anything built on a third-party mechanism, read that mechanism's full event/feature list, because the cheapest option is the one most likely to be missing from a list assembled from a single example. (c) Under-reading a capability biases toward the more complex design: had `transcript_path` really been session-end-only, the background-distiller option would have looked stronger than it is.

## A search built for a search box does not work as a search built for a sentence (2026-08-05)

**What went wrong:** E13's prompt-time recall wired the owner's whole prompt straight into E4's `hybridSearch`, on the reasoning that recall must reuse existing retrieval and not grow a second path. The acceptance test — seed a note about "a background distiller", then submit "why did we avoid a background distiller for capture?" — got **zero hits**, and the injected context was empty. The failure surfaced as `JSON.parse('')` in the test rather than as anything about search, because the recall path maps every failure to "inject nothing" so a bad hook can never cost the owner their prompt.
**Why:** `buildMatchQuery` prefix-matches each token and **ANDs them all** — exactly right for a search box, where three deliberate words should all appear. A natural-language prompt run through it demands that every "why", "did", "we", and "for" also appear in the note, so it matches almost nothing. Semantic search would have handled the sentence, but embeddings are opt-in and off by default, so keyword is the path that has to work. The deeper mistake was equating "reuse the retrieval" with "reuse the query": reuse of an index says nothing about whether the *query* built for one caller suits another.
**Fix / Correct approach:** Added `promptSearchTerms`/`recallQueries` in core — pure functions that strip stopwords, order the remaining terms longest-first as a rarity proxy, and emit progressively wider queries; recall tries them strictest-first and stops at the first with hits. Retrieval is still E4's, unchanged, and `brain search` behaviour is untouched (widening `buildMatchQuery` to OR would have degraded deliberate search for everyone). **General rules:** (a) When reusing a query-taking API from a new caller, ask what shape of input the *existing* callers give it — AND-vs-OR semantics is invisible in the signature and decides whether a sentence can ever match. (b) A code path that deliberately swallows failures into a benign default needs its happy path asserted by a test with real data, or the swallow hides a total failure — the same lesson as the E12 `reindexNote` entry, now in a second module. (c) An empty string is a legitimate output here, so the test must assert on *content retrieved*, never merely that the hook did not crash.

## An ADR named a safety mechanism that does not cover the path it was protecting (2026-08-05)

**What went wrong:** [ADR 0014](docs/adr/0014-ambient-capture-and-recall-via-agent-client-hooks.md) accepted unattended capture writes into owner-authored notes, and justified it in Consequences with "recoverability rests on trash, atomic rename, and the conflict guard." The first two are true. The third is not: the E3 never-clobber guard is `updateNoteBlocksGuarded`, wired **only** to the desktop editor's IPC. Captures are filed through MCP/CLI, which call the unguarded `updateNoteBlocks` — an agent has no `baseHash` to offer. So the single most consequential risk in the ADR was signed off against a mitigation that never applied to it, and the same wrong claim propagated into PRD §3.9 and an E13 acceptance criterion.
**Why:** The guard was reasoned about as a property of *the vault* ("this codebase never clobbers") when it is a property of *one call path*. `docs/guides/agent-integration.md` already documented the gap under "Concurrency (operator note)" — the fact was written down in this repo and simply not carried across to the decision that depended on it. Nothing failed, because a missing safety net produces no error; it only shows up the day it is needed.
**Fix / Correct approach:** Attached a dated **Correction** to the accepted ADR rather than editing its text (append-only discipline), corrected PRD §3.9 and the E13 criterion to state what actually holds, and added tests in `packages/mcp/src/server.test.ts` ("what protects an unattended capture write") that pin the real behaviour: last-writer-wins with no conflict raised, writes atomic, deletes recoverable. The criterion for the guard is now explicitly **unchecked** with the open decision recorded. **General rules:** (a) When an ADR leans on an existing safeguard, `grep` for the safeguard's call sites and confirm the *new* path is one of them — naming a mechanism is not the same as being covered by it. (b) A safety claim deserves a test more than a feature does, because its absence is silent; if a claim cannot be expressed as a passing test, it is a hope. (c) When an operator note in the guides contradicts a claim in a decision record, the guide is usually the one that was written while looking at the code.

## The hook's cost was an import, not the work it did (2026-08-05)

**What went wrong:** E13's hook paths were designed around one performance constraint — keep WASM SQLite off the cheap paths — and a static import-closure test proved that held. A `stop` invocation measured ~40 ms, so the job looked done. Measuring the *built binary* end-to-end against realistic fixtures told a different story: `session-start` 277 ms, `stop` on a 19 MB transcript 284 ms, and a prompt too short to search — a path whose entire job is to return immediately — **715 ms**. Three separate problems, none visible from unit tests.
**Why:** (1) The dominant cost was importing `@blocknote/server-util` (~400 ms) via `packages/core`'s barrel. The load-cost guard listed it as forbidden and correctly showed it *unreachable from `ambient-runtime`* — but recall imports the barrel on purpose, so it paid the full price, as did `brain` for a plain read and `brain-mcp` at startup. The guard proved a true statement about the wrong path. (2) `sessionSkeleton` read the whole transcript; a real 50 MB / 9.8k-line session cost ~190 ms and ~330 MB RSS on every stop, while the extracted skeleton hit its caps long before the end. (3) Recall's cheap "is this prompt worth searching" check lived *inside* the module reached by dynamic import, so "ok" paid the entire import to learn it had nothing to do.
**Fix / Correct approach:** BlockNote is now imported lazily inside `markdown.ts` (both exports were already async, so it cost nothing — barrel import 424 ms → 38 ms, benefiting every headless surface); capture tail-reads a 4 MB window, the measured knee; and the worth-searching predicate moved to pure core so it gates the dynamic import. Result: 39 / 46 / 154 ms against a 29 ms `node` baseline, guarded by `ambient-perf.test.ts` and `recall-perf.test.ts`. **General rules:** (a) For a short-lived process, measure the *process*, not the function — module-graph cost can dwarf the work, and a unit test never sees it. (b) A guard that passes tells you only what it asserts: "SQLite is unreachable from module X" is not "module X's callers are fast". State which path a perf guarantee covers, and check the paths it does not. (c) An early-return fast path must be reachable *before* the expensive import, or it is not a fast path — put the predicate where the cheap caller can already see it. (d) Realistic fixtures are the whole game here: a 2-file transcript and a 2-note vault hide every one of these.

## Headless conversion needs an explicit document with BlockNote 0.58 (2026-12-16)

**What went wrong:** The dependency upgrade built and typechecked, but Markdown conversion failed across core tests.
**Why:** The new server editor accepts an omitted document at construction and only reports the missing DOM when a conversion runs.
**Fix / Correct approach:** Load the server editor and its DOM helper lazily, pass a shared document at construction and verify real Markdown round trips through both core and Electron.

## Test the packaged search and Markdown workers (2026-12-16)

**What went wrong:** Splitting the main bundle introduced a duplicate top-level `require`. A subsequent packaged Markdown smoke test found a missing `y-prosemirror` import even though workspace tests passed.

**Why:** The bundler injects its own loader. The workspace also resolves optional BlockNote peers that the packaged app can omit.

**Fix / Correct approach:** Scope the SQLite loader to the open function, give the CLI loader its own name and declare the Yjs peers directly. Keep the ambient import guard effective. Test opening a Markdown note, embedding it offline and running the bundled hooks in a packaged app with an isolated profile.

## Reconcile deleted notes in one transaction (2026-12-16)

**What went wrong:** Offline deletions blocked startup even with embeddings disabled. A rebuild could also reuse chunk IDs while older vectors were still present.

**Why:** Pruning committed several writes per missing file on the main thread. SQLite can reuse a deleted row ID before an in-flight provider returns.

**Fix / Correct approach:** Run reconciliation in the search process and batch pruning with the scan. Clear vectors during rebuilds and verify the text and active provider before saving delayed results. Test both the event loop and the correctness of the refreshed index.

## Test an index downgrade with real data (2026-12-16)

**What went wrong:** The old WebAssembly driver could not reopen a database after Node’s SQLite had written it in WAL mode.
**Why:** The two drivers shared the schema but their file systems supported different journal modes.
**Fix / Correct approach:** Use the rollback journal. Close each connection and verify search, embeddings and deletes across a round trip through both engines.

## Opening Settings must not prompt the keychain (2026-12-16)

**What went wrong:** An unsigned Mac build stalled on quit after opening Settings, even without a debugger.
**Why:** Mounting the provider panel requested keychain availability before anyone needed a stored credential.
**Fix / Correct approach:** Only access the keychain for a stored secret or an explicit save. Start keyword search independently. Check both ordinary quit and automated shutdown on a packaged build.

## Check offline fonts in the built drawing editor (2026-12-17)

**What went wrong:** The canvas rendered correctly, but Chromium reported hundreds of blocked CDN font requests.
**Why:** Excalidraw 0.18 appended a remote fallback even with the local asset path configured.
**Fix / Correct approach:** Bundle the font files, remove the SDK’s fallback when bundling and test the built editor for blocked font loads. Keep the local content security policy in place.

## Check enlarged screenshots with a keyboard (2026-12-17)

**What went wrong:** On a narrow viewport, a screenshot opened in a modal but keyboard users could not pan across it.
**Why:** The close button received focus and the horizontal scroll area had no tab stop.
**Fix / Correct approach:** Make the labelled scroll area focusable and give it a visible inset outline. Test Tab, arrow keys, Escape and focus return with the dialog open at phone width.

## Test the editor surface after BlockNote upgrades (2026-12-17)

**What went wrong:** The note body showed a white rectangle on the paper background, even after switching to dark mode.
**Why:** BlockNote 0.58 resolves new colour variables on its theme roots. Our previous overrides no longer applied, and the editor read the OS preference once at launch.
**Fix / Correct approach:** Use the current theme variables and pass the app’s resolved theme to the editors. Compare the actual writing surface with its container in both themes in the Electron test.

## Give standalone SVGs a title (2026-12-17)

**What went wrong:** The first lint run flagged six new brand assets for missing accessible names.
**Why:** Biome checks the SVG files themselves, even when a decorative CSS background sits next to a visible name.
**Fix / Correct approach:** Include a title in each standalone SVG. Hide decorative instances from assistive technology when the adjacent text already names the product.

## Check native update readiness on macOS (2026-12-17)

**What went wrong:** The installed app offered a restart before macOS finished staging the update. A first-run Markdown notice also covered the restart button.
**Why:** The downloader announces the ZIP before the native updater has finished its authorisation step. Both notices occupied the bottom right corner.
**Fix / Correct approach:** Wait for Electron’s native update-downloaded event on macOS. Keep the restart action clear of other notices and check its click target in Electron. Verify the version in Applications after an upgrade.

## Keep the updater test clock inside the build output (2026-12-17)

**What went wrong:** The first timer test package failed when electron-builder tried to include a clock wrapper from a temporary directory outside the app.
**Why:** The packager protects the archive from external files in unsafe locations.
**Fix / Correct approach:** Stage the test entry point in the ignored desktop build output, use a separate bundle ID and local feed, then rebuild the normal output before packaging a release.

## Run hook tests in a checkout with spaces (2026-12-22)

**What went wrong:** Three import and performance tests failed to find their source files under a checkout containing a space.
**Why:** Reading a file URL’s pathname directly left the space encoded as `%20`.
**Fix / Correct approach:** Resolve sibling sources from `import.meta.dirname` and run the suite from the actual checkout. Use `fileURLToPath` when converting a file URL.

## Keep renderer types on the public core boundary (2026-12-22)

**What went wrong:** The desktop type check could not name the inferred return type of the memory hook without reaching into a private core module.
**Why:** Inferring an exported React hook from mapped review data exposed an internal decision type across the package boundary.
**Fix / Correct approach:** Annotate the hook with the exported `MemoryInbox` contract. Rebuild core before type checking its consumers.

## Check what a standalone memory helper loads (2026-12-22)

**What went wrong:** The first local bundle for the Codex memory helper was 21 MB.
**Why:** Bundling the vault module for two functions pulled in the note format and editor dependencies.
**Fix / Correct approach:** Reuse the installed desktop runtime’s vault module at that boundary. The standalone memory logic was about 24 KB. Verify proposal, approval and recall together in a scratch vault using the installed runtime.

## Capture an opaque sidebar for the website tour (2026-12-22)

**What went wrong:** The landscape showed through the Agent memory screenshot, making the sidebar harder to read.
**Why:** A Mac window with vibrancy enabled produced a screenshot with an alpha channel.
**Fix / Correct approach:** Launch the production build with `BRAIN_NO_VIBRANCY=1` for tour screenshots. Check the lossless WebP for transparency and inspect it against the actual website background.

## Keep bridge build output separate from the checkout (2026-12-23)

**What went wrong:** The temporary executable name overlapped the upstream WhatsApp source directory on POSIX systems.
**Why:** The directory and the extensionless binary shared the same name.
**Fix / Correct approach:** Compile to a distinct temporary filename, check the result and then install it into the private profile. Verify the pinned source builds without launching a real linked device.

## Keep collection targets through a no-op installation (2026-12-23)

**What went wrong:** A reinstalled collection with no new messages lost its note paths. A later run could recreate a moved note or restore an intentionally removed link.
**Why:** Target tracking was derived from the list of changed files.
**Fix / Correct approach:** Resolve and persist all paths independently of planned changes. Test replay with an empty patch set, then a manual link removal and a moved target.

## Refresh links when the note index changes (2026-12-23)

**What went wrong:** Immediately after installation the sidebar could briefly report an empty vault and newly linked notes kept unresolved styling.
**Why:** The tree relied on the debounced watcher and the editor decoration refresh only ran on mount.
**Fix / Correct approach:** Refresh the tree on approval and re-run link decorations when note references arrive. Exercise actual navigation through both notes before returning to the library.

## Resolve nested imports from their containing file (2026-12-23)

**What went wrong:** The hook startup guard looked for collections/model.ts at the source root.
**Why:** The import walker assumed every local file lived in a single directory.
**Fix / Correct approach:** Resolve both sibling and parent imports from each module’s directory. Keep the positive barrel check and the lightweight hook check together.

## Keep reply controls independent of collection state (2026-12-23)

**What went wrong:** A damaged notes schedule could prevent the library from showing the stop controls for an otherwise valid reply job.
**Why:** The view loaded both schedules together while the timer ran replies first.
**Fix / Correct approach:** Show each schedule independently, suppress sends if the notes state cannot be checked, and handle pause and removal during a run. Test a damaged schedule after enabling with a simulated sender.

## Bind approval to the complete action (2026-12-23)

**What went wrong:** The first reply validator treated names as safe text. A suggested name could add a commitment to a reply. An account or rules change between checks could also expose a message to a second model call.
**Why:** Draft fields were trusted for more than display and the first guard was reused across asynchronous boundaries.
**Fix / Correct approach:** Restrict every outgoing clause, including salutations. Keep routing outside the model. Recheck before each disclosure and at delivery, with a durable event reservation before the network write.

## Recheck the whole conversation boundary before using AI (2026-12-23)

**What went wrong:** A plausible reply to a stranger passed two model checks even though the answer had no supporting history. A newly synced conversation could also appear new before its older messages arrived.
**Why:** Two calls can make the same mistake. The latest message alone cannot establish the start of a conversation, the age of an entire burst or which account wrote older messages.
**Fix / Correct approach:** Verify the sender and owner throughout the scoped thread. Check the earliest chat and burst timestamps again before disclosing context or sending. Exclude generated messages from writing examples and omit unrelated People note lines. Require clarification or silence for questions without owner history. Test with a real model on synthetic conversations and an intentionally overconfident reviewer.

## Start Electron tests without activating the desktop (2026-12-23)

**What went wrong:** The default Playwright suite opened visible windows. Hiding the window in Electron still allowed brief Dock registration before the main script ran. A targeted editing test also relied on a previous test expanding its folder.
**Why:** macOS registers the application bundle before Electron runs JavaScript. The full suite masked the implicit navigation dependency.
**Fix / Correct approach:** Set LSUIElement on a disposable test launcher before startup and keep test windows hidden with rendering enabled. Use the shared launcher for screenshots too. Keep native Dock testing explicit. Open the folder in the editing test itself so it works in isolation.

## Keep Linux CI windows mapped inside Xvfb (2026-12-23)

**What went wrong:** Applying the Mac test setup to Linux CI as well left the desktop step running for over four minutes, longer than the entire previous job.
**Why:** Xvfb already provides an isolated display. Hiding Electron windows inside it changed the rendering conditions unnecessarily. The live job did not expose per-test logs.
**Fix / Correct approach:** Map the windows on Xvfb’s private display in CI and keep local interactive sessions hidden by default.
