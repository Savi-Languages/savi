# Flow (working codename — final product name is undecided; don't hardcode branding deeply)

Language-learning app for self-directed adult learners. Thesis: effectiveness = enjoyment × efficiency, and every design decision must be grounded in learning-science evidence (a research report exists as a separate artifact). The core differentiator: passively intercept system audio, transcribe it ON DEVICE, and turn what the user actually listens to into learning data — vocabulary tracking, spaced retrieval, and AI-generated personalized content.

## Architecture

Data flow: platform capture adapter → VAD → local Whisper → `LearningEvent` (append-only, client-generated UUID) → SQLite outbox → push/pull sync → cloud Postgres (single source of truth). Derived state (word knowledge, SRS schedules, streaks) is COMPUTED from events, never synced — conflicts disappear by construction.

- `crates/flow-core` — plain Rust library: capture trait, pipeline, event store. MUST NEVER depend on Tauri or any UI. It is the long-term asset; shells are replaceable.
- `apps/desktop` — Tauri 2 shell. Tray/menu-bar utility posture: always-on, forgettable, low idle footprint.
- `packages/shared` — TS mirrors of Rust event/stats types. Keep in sync with serde output (camelCase via serde rename).
- `services/api` — FUTURE: thin Hono/TS API (event ingestion, sync, Claude API calls). Not created yet.

## Commands

- `pnpm tauri dev` — run the app (window + tray)
- `pnpm tauri build` — local unsigned bundle (target/release/bundle/macos)
- `cargo test -p flow-core` — fast core test loop (use this; `cargo test --workspace` needs apps/desktop/dist to exist)
- `pnpm install` → if it reports ignored build scripts, run `pnpm approve-builds`

## Hard constraints (privacy & data model — do not violate)

1. **Raw audio NEVER leaves the device.** Transcription is local (whisper.cpp). This is a published product promise, not a setting. No "upload audio for better accuracy" features.
2. **Transcript text is sensitivity-tiered.** Aggregates sync by default; transcript snippets are independently toggleable; raw audio is never stored or synced. "Cloud off" = the outbox never drains — offline mode and opted-out mode must remain the same code path.
3. **Events are append-only and immutable**, with client-generated UUIDs (idempotent sync). Never add in-place mutation of historical events; corrections are new events.
4. **No API keys in the desktop binary.** All LLM calls go through our server.
5. **Capture never blocks on network.** Local SQLite write first, always.

## Tech paths NOT to take (decided, with reasons — revisit only with explicit founder sign-off)

- **No CRDT/sync platforms** (PowerSync, ElectricSQL, Automerge, Yjs). Our data is an append-only event log; `POST /events` + `GET /events?since=cursor` is the whole sync protocol. These platforms solve the hard mutable-data problem we deliberately don't have, and couple our schema to their machinery. Mutable bits (settings/profile) are last-write-wins.
- **No UI-framework switch to Flutter/Electron/native.** Decided after explicit comparison. Web tech reuses across desktop, browser extension (which MUST be HTML/JS), and future web dashboard; Tauri keeps the always-on footprint small (Electron-style idle memory gets uninstalled). If a pivot ever happens, flow-core survives via FFI (e.g. flutter_rust_bridge) — which is WHY flow-core stays Tauri-free.
- **The browser extension is never the capture vehicle.** MV3 background limits + Chromium-only + can't see non-browser apps. It is a future *metadata companion* (URL/title/subtitles → enrich events over localhost), nothing more.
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

1. **Spaced-retrieval efficiency engine** (spaced repetition + retrieval practice — the best-replicated findings; frequency-based vocab prioritization per Nation's lexical coverage work).
2. **SDT-aligned motivational layer** (autonomy-supportive design, competence feedback; enjoyment and anxiety are independent dimensions).
3. **Close the production gap**: conversational AI for output/interaction practice, interleaving.

First dogfooding language: **Spanish** (founder is learning it ahead of ~8-month Buenos Aires immersion 2026–27; native Mandarin, professional English, basic French — design for French→Spanish transfer: Romance scaffold, false-friend and pronunciation-interference traps). Lemmatization/tokenization is per-language — choose analyzers when a language is added, don't build a fake-generic layer.

## Platform gotchas (verified June 2026)

- `tauri::generate_context!` requires `frontendDist` (apps/desktop/dist) to exist at compile time — hence `dist/.gitkeep`. Use `cargo test -p flow-core` for the fast loop.
- Tray is core Tauri behind the `tray-icon` Cargo feature (no plugin). `.icon(app.default_window_icon()...)` panics if `bundle.icon` is emptied — keep `icons/`. macOS: left-click opens the menu when one is attached.
- macOS menu-bar-app posture: `set_activation_policy(ActivationPolicy::Accessory)` is stable but hidden in docs (darwin-only cfg). Kept commented out — it removes Cmd-Tab/dock presence, painful during dev.
- macOS system-audio capture (future) will require the Screen/Audio Recording permission; Core Audio process taps need macOS 14.4+, ScreenCaptureKit audio 13+.
- Unsigned local builds are fine; Gatekeeper right-click→Open, or `"signingIdentity": "-"`. Signing matters only for distribution.
- Root Cargo workspace MUST set `resolver = "2"` (virtual manifests default to 1; breaks Tauri feature unification).
