# Savi (working codename — final product name is undecided; don't hardcode branding deeply)

Language-learning app for self-directed adult learners. Thesis: effectiveness = enjoyment × efficiency, and every design decision must be grounded in learning-science evidence (a research report exists as a separate artifact). The core differentiator: passively intercept system audio, transcribe it ON DEVICE, and turn what the user actually listens to into learning data — vocabulary tracking, spaced retrieval, and AI-generated personalized content.

Second pillar (added 2026-06-10, both builders — see [docs/immersion-loop-design.md](docs/immersion-loop-design.md)): the **re-listen loop**. Subtitle-fidelity capture of what the user watches (browser extension), condensed into dialogue-only audio served to their phone, with passive listening counted back into the same learning data. Posture: personal tool for the two builders first; startup trajectory later (see the design doc's Productization Considerations — own-playback capture never ships in product builds).

## Architecture

Data flow: platform capture adapter → VAD → local Whisper → tokenize → **`TokenEncounter`** (Level-1 raw surface tokens) + **`LearningAction`** (deliberate/import, lemma-resolved), both append-only with client-generated UUIDs → SQLite **outbox** → **push-only** sync → cloud Postgres (**sole source of truth**). **Level-2** derivation — lemmatization → word knowledge, SRS schedules, streaks, synthesis — is COMPUTED from events, never synced. The **cloud** is the Level-2 engine for words (web AND desktop read the report from it); the daemon runs the same `vocab::EventLog` + `report_over`/`classify` seam only locally for its re-listen features. Conflicts disappear by construction (append-only, idempotent on UUID).

- `crates/savi-core` — plain Rust library, kept **lean**: event types (`encounter`/`event`), the per-language `analyzer`, the wire DTOs (`sync`), and the **Level-2** projection seam (`vocab`: `EventLog` + `report_over`/`classify`). MUST NEVER depend on Tauri or any UI. The long-term asset; both shells (daemon, cloud) link it — and the cloud links *only* this shared slice. All Level-1 / serving / dictionary code — the macOS `tap`, `condense`/`recap`, `dict`/`kanji`, `anki`, `card`, the SQLite `store`, `annotate`, `synthesis`, `stats` — was moved OUT to `savi-daemon` (2026-06). Don't add daemon-only modules here.
- `crates/savi-daemon` — the **daemon**: localhost API, Level-1 capture (macOS Core Audio taps **and** Windows WASAPI loopback behind one `CaptureSource` seam — `tap/macos.rs`, `tap/windows.rs`, everything above them shared), and a local SQLite **outbox** the client drains to the cloud. **Holds no cloud credential** — all cloud I/O is the client's. Auth: every route accepts the LAN token OR the pinned owner's Supabase JWT (`auth_jwt`) — the webview provisions JWKS + owner via `POST /v2/auth/trust`; the daemon NEVER fetches JWKS (no outbound I/O), and `?token=` stays LAN-token-only. Owns everything Level-1 + serving (the audio `tap`, `condense`/`recap`, `dict`/`kanji`, `anki`, `card`, the `store`, `annotate`, `synthesis`, `stats`), absorbed from savi-core. Links savi-core for the shared event types + analyzer + `vocab`; embeddable in the Tauri shell.
- `apps/desktop` — Tauri 2 shell. Tray/menu-bar utility posture: always-on, forgettable, low idle footprint. Webview hosts the shared UI over localhost.
- `packages/ui` — the shared learning UI (re-listen, words, synthesis views) + the `ApiClient` SDK + auth helpers. A **pure library, consumed as source** by the hosts — it is NOT independently built or run; each host renders the exported `App` behind its own `<AuthGate>`. Both `apps/desktop` and `apps/web` read words from the **cloud**, base-URL configurable (the desktop also hits its local daemon for re-listen audio). The offline service-worker modules (`sw.ts`, `episodeCache`, `rangeResponse`) live here but are **dormant** — the SW build + registration move to `apps/web` when the offline/cloud-audio PR lands. (Renamed from `packages/player`.)
- `apps/web` — browser client: the shared `packages/ui` pointed at the cloud.
- `packages/shared` — TS mirrors of Rust event/stats types. Keep in sync with serde output (camelCase via serde rename).
- `crates/savi-cloud` — all-Rust (axum) cloud: Postgres (Supabase) source-of-truth, Level-2 via savi-core, Supabase JWT verification (JWKS/ES256, HS256 fallback), LLM proxy, audio object storage. Replaces the earlier "thin Hono/TS `services/api`" idea.
- `docs/chat-scenes.md` — situation practice (SV-10): the planner → turn-loop → debrief shape, character isolation, the four `chat:` source modalities and how they route to depth weights, and the two scoped privacy exceptions.
- `docs/immersion-loop-design.md` — approved design (2026-06-10) for the capture + re-listen loop: extension capture adapter, word buckets as event projections, condensed audio + phone player, milestones M1–M3, productization considerations.

**Restructure (2026-06).** Cloud-centric, **push-only**: web AND desktop read aggregated Level-2 data from an all-Rust cloud (the sole source of truth + Level-2 engine) with the same Supabase login. The daemon is a **credential-free** local agent — Level-1 capture → SQLite **outbox**, exposed over localhost (`GET /v2/outbox`, `POST /v2/outbox/ack`); the **client** drains it and pushes to the cloud under the user's token, so the daemon never authenticates outward. Sync is **`POST /v2/events`** (idempotent on client UUID) — no pull, no cursor. Audio lives in the cloud, user-approved only (ambient raw audio never leaves the device). savi-core stays free of capture; the daemon owns Level 1.

**API & schema docs (keep in sync).** Every HTTP endpoint and database table has a one-file-each reference under `docs/{cloud-api,daemon-api,database}/`, with the shared vocabulary + project map in [`docs/README.md`](docs/README.md). When you add, change, or remove a route (`savi-daemon` or `savi-cloud`) or a table/migration (savi-core SQLite or savi-cloud Postgres), **update the matching doc page in the same commit.** Endpoints are documented under their `/v2/...` path; doc filenames carry no version token (older API versions live in git history, a tag/commit per release).

## Commands

- Dev scripts are `dev:<backend>:<host>` — `<backend>` picks where `/v2` goes, `<host>` which app runs. (`@savi/ui` has no dev server of its own — it's a pure library; run the UI through a host.)
  - `pnpm dev:remote:desktop` / `pnpm dev:remote:web` — app against the **deployed** cloud via `https://savi.tianxiaocao.com` (our domain's `/v2` proxy targets Cloud Run by serviceId, so clients survive Cloud Run URL changes; web reaches it through Vite's same-origin `/v2` proxy, mirroring prod's Firebase proxy). The raw run.app host lives ONLY in the GitHub `SAVI_CLOUD_RUN_HOST` var — PR-preview tagged revisions are only reachable directly.
  - `pnpm dev:local:desktop` / `pnpm dev:local:web` — app plus a **local cloud** (`scripts/dev-local.sh`): reuses one already serving on :8080, else spawns `cargo run -p savi-cloud` (in-memory store, real JWKS logins) and stops it on exit. Append `--db` to run the spawned cloud against the REAL Supabase Postgres (loads crates/savi-cloud/.env; writes are live).
  - **Service worker: ON by default for `dev:local:web`; `--no-sw` to disable** (flipped 0.45.4; `--sw` still accepted, now redundant). The script builds the worker into `apps/web/public/` and registers it, so a dev session runs production's audio path — the `drive-sw` `/drive-audio` range proxy. Without it, `audioSource` takes the `drive-blob` branch (whole file, one 200, no ranges) and the proxy is *unreachable* — a malformed-206 bug (v0.44.14) and the CORS-hidden `Content-Range` clip bug (0.45.4) both hid in exactly that gap, which is why the default flipped. `--no-sw` is how to exercise the desktop-style blob path in a browser. The worker is deleted on exit, and `main.tsx` unregisters any leftover worker when it's off — a service worker outlives its session and will otherwise haunt later runs. (First load after registration may need one reload before the worker controls the page. `dev:remote:web` bypasses the script and stays SW-less.)
- `pnpm build:desktop` — local unsigned bundle for whatever OS you are on. `build:macos` / `build:windows` build the same thing but **assert the host OS first** and fail with an explanation otherwise: `tauri build` targets the machine it runs on and cannot cross-compile (native bundlers, native whisper.cpp), so before that guard `pnpm build:windows` on a Mac silently produced a `.dmg`. Both platforms at once = merge a version bump and let CI do it. **macOS builds are `.dmg`-only**: with no `--bundles`, tauri also leaves `target/release/bundle/macos/Savi.app` behind — a ~139MB duplicate of what the DMG wraps — and it deletes that .app itself when only `dmg` is requested ("Clean up .app if only building dmg or updater", tauri-bundler `bundle.rs`). The flag lives in [scripts/build-desktop.mjs](scripts/build-desktop.mjs), NOT in `tauri.conf.json`: `bundle.targets` is global across platforms, so pinning it to `["dmg"]` would leave `pnpm build:windows` with no matching target at all. `pnpm build:macos --with-app` keeps the .app (handy for launching a fresh build without mounting the DMG). CI never goes through that script — release-desktop.yml drives tauri-action with its own `bundleArgs`. `pnpm build:web` — the web bundle. The **Windows** desktop build is supported as of SV-35 — toolchain, differences, and limits in [docs/windows.md](docs/windows.md). Verify Windows changes with `cargo check --workspace --target x86_64-pc-windows-gnu` (needs `rustup target add` + mingw-w64); everything except `whisper-rs-sys` cross-checks from a Mac. The bundle pins `bundle.macOS.minimumSystemVersion` to **10.15** — Tauri's default (10.13) is exported as `MACOSX_DEPLOYMENT_TARGET`, which reaches whisper.cpp through the `cmake` crate and fails the build (`std::filesystem` is unavailable below 10.15). Don't drop below 10.15; the Core Audio process taps that need 14.4+ are resolved at runtime via `dlsym` so the binary still loads on older systems. If you have a `target/` from before this fix, the old value is pinned in whisper's `CMakeCache.txt` and CMake never overwrites a cached variable on reconfigure — `cargo clean -p whisper-rs-sys` does **not** clear it (it leaves `OUT_DIR` intact). Delete `target/release/build/whisper-rs-sys-*/` outright.
- `cargo test -p savi-core` — fast core test loop (use this; `cargo test --workspace` needs apps/desktop/dist to exist)
- `pnpm install` → if it reports ignored build scripts, run `pnpm approve-builds`
- **External tools the daemon shells out to.** `ffmpeg`/`ffprobe` for condensing, and `yt-dlp` for `POST /v2/ingest/youtube`. **ffmpeg/ffprobe are now BUNDLED as Tauri sidecars** — `scripts/fetch-ffmpeg.mjs` puts them in `apps/desktop/src-tauri/binaries/` and every command that compiles the desktop crate (`build:desktop|macos|windows`, `dev:remote:desktop`, `dev:local:desktop`) ensures them first via `scripts/ensure-ffmpeg.mjs`; it is a ~0.2s no-op once they exist. They are **LGPL** builds and that is a licensing decision, not a preference: ffmpeg stays a subprocess we invoke, never a library we link, and swapping in a `-gpl` build to gain a codec changes what we may ship. Windows downloads a prebuilt; macOS COMPILES one (every maintained macOS prebuilt is `--enable-gpl`), so the first fetch there takes minutes. The binaries are gitignored (~65MB each). `yt-dlp` is still `PATH`-only (`brew install yt-dlp`), and the daemon falls back to `PATH` for ffmpeg when no sidecar is bundled. Tests that need them skip with a printed reason rather than failing, so a machine without them still runs green. The YouTube end-to-end tests additionally require `SAVI_YOUTUBE_E2E=1` because they hit the network: `SAVI_YOUTUBE_E2E=1 cargo test -p savi-daemon youtube`.

## Versioning (global semver — bump & sync on notable changes)

One **global semver** covers every component — **including the asbplayer fork** (decided 2026-07-14; previously excluded). The root `package.json` is the source of truth; `pnpm version:set X.Y.Z` (`scripts/set-version.mjs`) fans it out to all workspace package.jsons, the Cargo `[workspace.package]` version, `tauri.conf.json`, and our own crates' entries in `Cargo.lock` — **never hand-edit a component's version individually**; `pnpm version:check` verifies sync (the lock included — leave it stale and every `cargo` run dirties the worktree with a diff that returns as fast as you discard it). The one deliberate manual step: the fork's version lives in its `extension/wxt.config.ts` (`const version = '…'`), which the fan-out script can't reach — bump it alongside every `version:set`. **When you ship a notable change (feature, endpoint, breaking fix), bump the version as part of that work** — minor for features, patch for fixes; the `/v2/` API path only moves on breaking contract changes. The bump is also what **ships the desktop app**: merging a PR whose version has no `v<version>` tag yet builds macOS + Windows bundles into a GitHub Release ([release-desktop.yml](.github/workflows/release-desktop.yml), [docs/ci-cd.md](docs/ci-cd.md)); a merge that didn't bump releases nothing. Both API surfaces serve the build identity at `GET /v2/info` (semver + git SHA + built-at, baked in by each crate's `build.rs`; CI/cloudbuild pass the SHA via `_GIT_SHA` since Docker contexts have no `.git`) — check it before diagnosing "is the deployed thing current?".

## Hard constraints (privacy & data model — do not violate)

1. **Raw audio from ambient/system-tap capture NEVER leaves the device without user consent.** Transcription is local (whisper.cpp). This is a published product promise, not a setting. No "upload audio for better accuracy" features. *(Scoped 2026-06-10: the user-initiated re-listen library — condensed audio the user deliberately captured from their own playback — is the sole exemption from "never stored". Cloud sync of library audio stays OFF by default but can be enabled by the user. Product builds exclude own-playback capture entirely — see docs/immersion-loop-design.md → Productization Considerations.)* *(Scoped 2026-08-29, SV-10: **deliberate push-to-talk speech the user records of themselves** is the second exemption. Scene-practice voice input is captured only while the user holds the record control, is sent to a cloud speech-to-text provider at the user's own request, is **never written to disk on either side**, and is discarded the moment a transcript comes back. Disclosed before first use, with acceptance recorded (`chatConsent`). This constraint's subject is audio Savi OVERHEARS; that is audio the user PERFORMS, for the one feature that requires it. Nothing about ambient or system-tap capture changes — it is still transcribed on-device and still never leaves it, and there is still no "upload audio for better accuracy" switch anywhere. Enforced structurally: `crates/savi-cloud/src/stt.rs` cannot reach a store or a filesystem, and tests assert that. See [docs/chat-scenes.md](docs/chat-scenes.md).)*
2. **Transcript text is sensitivity-tiered.** Aggregates sync by default; transcript snippets are independently toggleable; ambient-capture raw audio is never stored or synced (the re-listen library above is the sole, explicitly-scoped exception — local-first, sync off by default). *(SV-10: situation-practice transcripts are stored in cloud object storage BY DESIGN — a scene you cannot reopen is not worth having — disclosed before first use and deletable by the user, which deletes the stored object too. That is text the learner deliberately produced in a feature whose purpose is producing it, not something Savi overheard.)* "Cloud off" = the outbox never drains — offline mode and opted-out mode must remain the same code path.
   **Product analytics (PostHog) is a separate, stricter pipe: codes and numbers ONLY** — never transcript text, episode titles, library ids, lemmas, or paths, because it leaves the device for a third party. The daemon's stderr for the same moment deliberately DOES name the episode, so forwarding a log line into an event is the obvious implementation and the leaking one; classify into a reason code instead (`capture_error_code`, the UI's `clipFailureReason`). Enforced by a test, not by review — see [docs/observability.md](docs/observability.md), which also covers the three pipes (cloud logs, desktop stderr, analytics) and when each is on.
3. **Events are append-only and immutable**, with client-generated UUIDs (idempotent sync). Never add in-place mutation of historical events; corrections are new events.
4. **As few API keys in the desktop binary as possible.** All LLM calls go through our server. *(Personal-mode note, 2026-06-10: until `services/api` exists, card-enrichment may read an LLM key from the local daemon's config file — never committed, never bundled into a distributed binary. Revisit at productization.)* Analytics (e.g., PostHog) keys may be included in the shipped binary.
5. **Capture never blocks on network.** Local SQLite write first, always.

## Errors (one shape, everywhere)

**Every failure is an object, and it reaches the UI.** `packages/ui/src/lib/saviError.ts` defines it; nothing in the repo should invent its own error shape or hand the UI a bare sentence.

| field | what it holds | example |
| --- | --- | --- |
| `component` | where it happened, coarse → fine | `chat.planner`, `api`, `cloud.ai` |
| `code` | what happened — stable, snake_case | `ai_chain_failed` |
| `summary` | what that code means, one fixed line | "every AI provider refused or failed" |
| `detail` | provider bodies, HTTP text, stacks | *(local only — see below)* |
| `facts` | numbers and booleans worth counting | `{ status: 502, truncated: true }` |
| `cause` | the fault underneath this one | |

**Rules, in order of how easily they are broken:**

1. **Never collapse a reason.** A function that returns `T | null` on failure destroys the one thing the learner and the operator need. Throw a fault, or return one. `planScene` returned `SceneState | null` and four unrelated failures reached the screen as the same sentence — that is the bug this standard exists to prevent, not an anecdote.
2. **`summary` is derived from `code`**, via `FAULT_SUMMARIES`. There is no parameter for it. That is what makes it safe to transmit.
3. **`detail` never leaves the device.** It carries prompt fragments, provider output and the learner's own sentences. It is for the screen and the clipboard. `facts` is typed to numbers and booleans so a string cannot smuggle text past the boundary; identity belongs in `component`/`code`.
4. **Reporting happens at construction, not at display** — a fault that is swallowed or retried is exactly the one worth knowing about, and "remember to report it" is not a mechanism. Once per fault: `toSaviError` passes an existing one through rather than re-reporting. `expected: true` opts out, and should be argued for at the call site.
5. **Catch blocks normalise.** `toSaviError(e, { component, code })` is the shape every `catch` uses; the original is preserved in `detail`, so nothing is lost on the way up.

**Where each pipe takes it** (the three pipes are in [docs/observability.md](docs/observability.md)):

- **Product analytics (PostHog)** — `component`, `code`, `summary`, `facts`. Never `detail`. This is hard constraint #2 holding by construction rather than by review, and a test asserts it.
- **The UI** — `FaultNotice` shows one sentence naming the deepest cause; component, code, facts, the chain and every `detail` sit behind a `<details>` with a copy button. A view may show less, but the whole thing is always one click away.
- **savi-cloud** — the same shape, logged to stderr (Cloud Run logs in production, the console in dev) as one structured line. The cloud has no analytics pipe of its own and should not grow one; a fault it returns to a client is reported by that client.

## Tech paths NOT to take (decided, with reasons — revisit only with explicit founder sign-off)

- **No CRDT/sync platforms** (PowerSync, ElectricSQL, Automerge, Yjs). Our data is an append-only event log; `POST /events` (push-only, idempotent on UUID) is the whole sync protocol — clients read derived state from the cloud, so there is no pull and no cursor. These platforms solve the hard mutable-data problem we deliberately don't have, and couple our schema to their machinery. Mutable bits (settings/profile) are last-write-wins.
- **No UI-framework switch to Flutter/Electron/native.** Decided after explicit comparison. Web tech reuses across desktop, browser extension (which MUST be HTML/JS), and future web dashboard; Tauri keeps the always-on footprint small (Electron-style idle memory gets uninstalled). If a pivot ever happens, savi-core survives via FFI (e.g. flutter_rust_bridge) — which is WHY savi-core stays Tauri-free.
- **The browser extension is not the *ambient* capture vehicle — but it IS the high-fidelity capture adapter for subtitled streaming.** *(Revised 2026-06-10 by both builders; see docs/immersion-loop-design.md.)* MV3 background limits + Chromium-only + can't see non-browser apps still rule it out for always-on ambient capture — that remains the OS tap's job. But for capture-while-watching (Netflix/YouTube with the tab open and the user present), the extension gets what ASR can't: exact subtitle text + millisecond timestamps, the dual-sub/line-replay watching UX (which must live in-page), and DRM-safe tab audio via the offscreen-document MediaRecorder pattern. It feeds the desktop app over localhost behind the same `CaptureSource` seam.
- **No OS-wide audio capture on mobile — it is impossible.** iOS/Android prohibit capturing other apps' audio; no plugin or workaround changes this. Mobile = companion app (review, stats, SRS, generated content) someday; it never dictates the capture architecture.
- **No end-to-end encryption of synced transcripts (for now).** E2EE would block server-side AI processing — half the product. Honest privacy policy + encryption at rest + real account deletion instead. Revisit only as an explicit feature decision.
- **Don't couple to platform-proprietary cloud APIs.** API stays a portable stateless Hono/TS service; Postgres is external (Supabase/Neon); clients talk to our own domain (DNS cutover = migration). Wrap any queue/cron/workflow product behind our own `enqueue(job)`-style interface. Heavy/GPU server work (if ever) is a sidecar service reading the same Postgres, not a platform migration.
- **No shallow gamification.** Points/badges/leaderboards carry documented overjustification risk (extrinsic rewards crowding out intrinsic motivation). The motivational layer is SDT-aligned (autonomy, competence, relatedness). Streak mechanics only with the same critical lens.
- **Don't market or design for "ease-of-effort."** The brand claim is ease-of-momentum (friction removal → persistence), not "learning without effort" — the latter is an overclaim that attracts the wrong users and undermines a research-grounded brand.
- **Don't aggregate late.** Roll fine-grained capture into per-session/per-source events ON DEVICE before upload. Don't ship every 5-second window to Postgres.
- **Tailwind is v4**: no tailwind.config.js, no PostCSS step, no `init` command. Vite plugin + `@import "tailwindcss";` only.
- **Keep `tauri` crate and `@tauri-apps/api` on the same minor** (currently 2.11.x). Mismatched minors cause weird IPC failures.
- **Webview discipline.** UI runs on WKWebView/WebView2/WebKitGTK — check Linux WebKitGTK support before using bleeding-edge web APIs.

## Product roadmap (from the research report — three stages, in order)

1. **Spaced-retrieval efficiency engine** (spaced repetition + retrieval practice — the best-replicated findings; frequency-based vocab prioritization per Nation's lexical coverage work). Ships alongside an **AnkiConnect edge adapter** (known-words seed-import from existing decks + card export) — both, not either/or (decided 2026-06-10). Anki stays the power-user bridge; savi's own SRS is the product path.
2. **SDT-aligned motivational layer** (autonomy-supportive design, competence feedback; enjoyment and anxiety are independent dimensions).
3. **Close the production gap**: conversational AI for output/interaction practice, interleaving.

First dogfooding languages: **Spanish** (Leon — learning it ahead of ~8-month Buenos Aires immersion 2026–27; native Mandarin, professional English, basic French — design for French→Spanish transfer: Romance scaffold, false-friend and pronunciation-interference traps) and **Japanese** (Khalifa — advanced: fluent daily conversation, mining domain vocabulary and N1 kanji readings; low mining volume, heavy passive listening; needs MeCab-family lemmatization, pitch accent, JLPT/furigana depth — much of it ports from his ondoku app). Lemmatization/tokenization is per-language — choose analyzers when a language is added, don't build a fake-generic layer.

## Platform gotchas (verified June 2026)

- `tauri::generate_context!` requires `frontendDist` (apps/desktop/dist) to exist at compile time — hence `dist/.gitkeep`. Use `cargo test -p savi-core` for the fast loop.
- Tray is core Tauri behind the `tray-icon` Cargo feature (no plugin). `.icon(app.default_window_icon()...)` panics if `bundle.icon` is emptied — keep `icons/`. macOS: left-click opens the menu when one is attached.
- macOS menu-bar-app posture: `set_activation_policy(ActivationPolicy::Accessory)` is stable but hidden in docs (darwin-only cfg). Kept commented out — it removes Cmd-Tab/dock presence, painful during dev.
- macOS system-audio capture requires the Screen/Audio Recording permission; Core Audio process taps need macOS 14.4+, ScreenCaptureKit audio 13+. **Windows needs no permission at all** for loopback capture, but per-process loopback needs Windows 10 build 20348+ (the whole-endpoint mixdown works everywhere).
- **Windows subprocesses must not pop a console.** The shipped app is a GUI process, so every console child it starts allocates a visible console window — ffmpeg runs several times per condense. Spawn external tools through `crate::proc::tool` (sets `CREATE_NO_WINDOW`), never `Command::new` directly; a Mac-only developer will not see the regression.
- **Don't shell out to `date`, `pkill`, or friends.** Windows has none of them. The `/v2/info` build stamp computes its own timestamp for exactly this reason (it silently read `unknown` on Windows before SV-35).
- Unsigned local builds are fine; Gatekeeper right-click→Open, or `"signingIdentity": "-"`. Signing matters only for distribution.
- Root Cargo workspace MUST set `resolver = "2"` (virtual manifests default to 1; breaks Tauri feature unification).

## Explicit Confirmation
When planning to perform changes to the database structure or the API endpoints, always explicitly get the developer's confirmation, whether by putting them in the plan or asking them directly.

## Minimizing Permission Prompts

`.claude/settings.local.json` and `.claude/settings.json` pre-approves a specific set of bash patterns. **Always shape your commands to match an allowlisted pattern when one exists** — every prompt interrupts the user, and most prompts are caused by avoidable formatting (extra flags, redirects, pipes) rather than by the underlying command being unsafe. Before running a non-trivial bash command, mentally check it against the allowlist and rewrite if needed. The currently allowed forms (check the file for the authoritative list) include:

- Read-only inspection: `ls …`, `tail …`, `grep …`, `tree …`, `echo …`, plus any `<cmd> --version` and `<cmd> --help …`
- Git (only these subcommands): `git add …`, `git status …`, `git log …`, `git diff …`, `git fetch …`, `git worktree add …`, `git worktree list …`, `git branch --show-current …`

Guidelines to stay inside the allowlist:
- **Never combine `cd` with `git` in one compound command.** Per Claude Code's documented permission rules, a compound that contains both `cd` and a `git` subcommand *always* prompts — even when both pieces have explicit `allow` rules. Run the `cd` as one Bash call and the `git` command as the next. (Other compounds, e.g. `cd … && ls`, are fine when each piece matches an allow rule.)
- **Don't insert options between `git` and the subcommand.** The allowlist matches `git <sub>` as a literal prefix, so any pre-subcommand flag (`--no-pager`, `-C <path>`, `-c <k=v>`, `--git-dir=…`) breaks the match and triggers a prompt. These flags are also rarely necessary — the pager doesn't auto-open in non-TTY bash, and you can `cd` into the worktree (in a separate Bash call, per the rule above) instead of using `-C`.
- **Drop other shell noise that breaks pattern matching**: avoid `2>&1` and pipes when an allowed command would otherwise match cleanly. If you need to chain inspection commands, prefer separate Bash tool calls over piping.
- **Stay inside the working directory.** Bash commands that touch paths outside the repo directory (`savi/`) trigger a separate filesystem-scope check and will prompt regardless of the bash allowlist.
- **Prefer the dedicated tool over Bash** for file I/O — Read/Edit/Write don't hit the bash allowlist at all.
- **Use the user-allowed git subcommands.** For anything not in the list above (`git rebase`, `git commit`, `git push`, etc.) you'll be prompted; that's fine, just don't be surprised.
- **Leave the permissions (`.claude/settings.local.json`) untouched** — if a command is being prompted, run it and let the user approve, or ask them to widen the rule.

## Parallel Development Workflow (Worktrees)

Feature work in this repo runs in parallel across multiple agents, so **every feature lives on its own git worktree branched from `main`**. Do not implement feature changes directly on `main`, or on an unrelated feature branch.

### Rules
- **One feature = one worktree = one branch off `main`.** Never mix changes for two different features in the same worktree.
- **Before editing any code, confirm which worktree the work belongs to.** If the user's request does not clearly map to the current worktree's feature, **stop and ask**:
  - "Which existing worktree should this go on?", or
  - "What should the new worktree's branch name be?" (suggest a name like `feature/<short-description>` if helpful)
- **Create new worktrees from `main`**, not from the current branch:
  ```bash
  git fetch origin
  git worktree add ../savi-<feature-slug> -b <branch-name> origin/main
  ```
- **Immediately set the new branch's upstream to a same-named remote branch.** `git worktree add ... origin/main` sets the new branch's upstream to `origin/main`, which means a bare `git push` will try to push *to main*. Always re-point it before doing any push:
  ```bash
  git push -u origin <branch-name>
  ```
  This creates `origin/<branch-name>` and switches the upstream to it, so future `git push` / `git pull` operate on the feature branch, not `main`.
- **When work is complete: commit, do not merge.** The user handles all merging into `main`. Never run `git merge` into `main` or `gh pr merge`. Opening a PR is fine only if the user explicitly asks.
- **Rebasing the feature branch onto updated `main` is allowed and encouraged** to keep the feature branch current. This only rewrites history on the feature branch — `main` itself stays untouched:
  ```bash
  git fetch origin
  git rebase origin/main
  ```
  Resolve conflicts on the feature branch; never push or force-push to `main` to "fix" them.
- **Do not delete worktrees or branches** after committing — the user may still need them for review or merge.

### When in doubt
If you cannot tell whether a request belongs to the current worktree, a different existing worktree, or a brand-new one, **ask before touching files**. It is always cheaper to confirm than to commit feature work to the wrong branch.

### Commit cadence

Always commit (and push) at natural milestones — when a feature is done, a fix is verified, or a coherent chunk of work is complete. Don't leave finished work uncommitted across turns.

## Testing
**Always** test your implementations. This includes unit tests and integration tests when applicable. Blackbox testing is preferred. For visual integration tests, please make sure to always verify visual layout, even taking screenshots sparingly if necessary.