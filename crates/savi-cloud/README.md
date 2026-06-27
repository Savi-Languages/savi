# savi-cloud

The all-Rust source-of-truth API (CLAUDE.md restructure). Stores the
append-only event log in Postgres, serves event sync, and computes Level-2
projections for thin web/mobile clients using **the same savi-core code the
daemon runs** — so reports never diverge.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET  | `/health` | liveness |
| POST | `/v1/events` | idempotent batch ingest (`EventBatch`) → `PushResponse` |
| GET  | `/v1/events?since=<seq>` | pull events after a server-`seq` cursor → `PulledEvents` |
| GET  | `/api/words/{lang}/report` | New/WordBox projection (`BucketReport`) |
| POST | `/api/words/mark-known` | record `marked_known` for the user |

`/v1/*` is the daemon↔cloud sync protocol; `/api/*` MIRRORS the daemon's read/
write contract so the shared UI's ApiClient hits either backend unchanged. All
routes require `Authorization: Bearer <supabase-jwt>`.
Read endpoints still to port from the daemon (same fetch → savi-core shape):
synthesis, word detail (`/v1/words/{lang}/{term}`), review-due, stats/today.

## Auth

Supabase Auth issues the JWT; this service only **verifies** it (HS256 with the
project JWT secret) and reads `sub` as the user id. No sessions, no API keys in
clients. Set `SUPABASE_JWT_SECRET` (and optionally `SUPABASE_JWT_AUD`, default
`authenticated`). Auth is **fail-closed**: the service refuses to start without
the secret unless `SAVI_ALLOW_DEV_AUTH=1` is set, which enables **DEV auth**
(`Bearer dev:<user-id>`) for local use only and disables real authentication.

## Backends

A `Store` trait with two impls:

- **In-memory** (default build): zero dependencies, used by the test suite and
  local dev. `cargo test -p savi-cloud` runs the full HTTP suite with no DB.
- **Postgres** (`--features postgres`): Supabase Postgres via sqlx. A single
  `events_seq` sequence stamps both tables for a globally-ordered pull stream;
  idempotency is the UUID primary key + `ON CONFLICT DO NOTHING`.

## Run locally

```bash
# No DB, dev auth (explicit opt-in — disables authentication, local only):
SAVI_ALLOW_DEV_AUTH=1 cargo run -p savi-cloud
curl -H 'Authorization: Bearer dev:me' localhost:8080/api/words/ja/report

# With Postgres (Supabase):
export DATABASE_URL=postgres://...           # Supabase connection string
export SUPABASE_JWT_SECRET=...               # Project Settings → API → JWT secret
cargo run -p savi-cloud --features postgres  # applies migrations/0001_init.sql on boot
```

## Deploy (Google Cloud Run)

Container build context is the repo root:

```bash
docker build -f crates/savi-cloud/Dockerfile -t savi-cloud .
# push to Artifact Registry, then `gcloud run deploy` with DATABASE_URL +
# SUPABASE_JWT_SECRET set as service env vars.
```

The image embeds savi-core's IPADIC dictionary (lemmatization runs in the
cloud); no external NLP runtime is required.
