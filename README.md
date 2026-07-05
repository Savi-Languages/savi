# Savi (working codename)

Language-learning app for self-directed adult learners. The desktop app passively captures system audio, transcribes it on device, and turns what you actually listen to into learning data. It also closes the loop the other way: subtitle-fidelity capture of what you watch (browser extension), condensed into dialogue-only audio you re-listen to on your phone — with passive listening counted back into your vocabulary model. See [CLAUDE.md](CLAUDE.md) for architecture, hard constraints, and decided-against tech paths, and [docs/immersion-loop-design.md](docs/immersion-loop-design.md) for the approved capture + re-listen design (2026-06-10).

## Layout

- `crates/savi-core` — plain Rust library: event types, per-language analyzers, Level-2 projections (never depends on Tauri/UI)
- `crates/savi-daemon` — the daemon: localhost API, Level-1 capture, local SQLite replica, sync client
- `crates/savi-cloud` — all-Rust (axum) cloud: Postgres source-of-truth, Level-2 via savi-core, Supabase JWT auth
- `apps/desktop` — Tauri 2 shell (hosts the shared UI over the local daemon)
- `apps/web` — browser client: the shared UI pointed at the cloud
- `packages/ui` — shared learning UI / offline-capable PWA (used by both shells)
- `packages/shared` — TS mirrors of Rust event/stats types

See [CLAUDE.md](CLAUDE.md) for the full architecture and the cloud-centric restructure.

## Commands

Prerequisites: Rust (rustup stable), Node ≥ 20.19, pnpm. If `cargo` isn't found, `source "$HOME/.cargo/env"`.

Setup & testing:

```sh
pnpm install            # once; run `pnpm approve-builds` if scripts were ignored
cargo test -p savi-core # fast Rust test loop
pnpm build:desktop      # build desktop local unsigned bundle
pnpm build:web          # build web
```

Local run with local backend:
```sh
pnpm dev:local:desktop  # run desktop app
pnpm dev:local:web      # run web app
```
Add a trailing `-- --db` to the above commands to link to the prod Supabase database.

Local run with remote (deployed prod) backend:
```sh
pnpm dev:remote:desktop  # run desktop app
pnpm dev:remote:web      # run web app
```

## Deployment & CI

- **Cloud** (`savi-cloud`) runs on Google Cloud Run; **web** (`apps/web`) on Firebase Hosting at <https://savi-languages-prod.web.app>, which also proxies `/v2/**` to the cloud (same origin — no CORS).
- **Merge to `main` auto-deploys** both, via GitHub Actions ([deploy-cloud.yml](.github/workflows/deploy-cloud.yml), [deploy-web.yml](.github/workflows/deploy-web.yml)).
- **PR previews:** every PR gets a Firebase preview channel automatically; add the **`backend preview`** label to a PR to also spin up a no-traffic Cloud Run preview. Setup + details in [docs/ci-cd.md](docs/ci-cd.md).