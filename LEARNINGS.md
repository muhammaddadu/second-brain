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
