# Flow (working codename)

Language-learning app for self-directed adult learners. The desktop app passively captures system audio, transcribes it on device, and turns what you actually listen to into learning data. See [CLAUDE.md](CLAUDE.md) for architecture, hard constraints, and decided-against tech paths.

## Layout

- `apps/desktop` — Tauri 2 shell (React + TS + Vite + Tailwind)
- `crates/flow-core` — plain Rust core: capture seam, learning events, SQLite event store
- `packages/shared` — TS mirrors of core types
- `services/` — reserved for the future cloud API (Hono/TS + Postgres); will join `pnpm-workspace.yaml` when created

## Commands

```sh
pnpm install            # once; run `pnpm approve-builds` if scripts were ignored
pnpm tauri dev          # run the app (window + tray)
pnpm tauri build        # local unsigned bundle
cargo test -p flow-core # fast Rust test loop
```

Prerequisites: Rust (rustup stable), Node ≥ 20.19, pnpm. If `cargo` isn't found, `source "$HOME/.cargo/env"`.
