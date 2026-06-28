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
| GET  | `/v1/words/{lang}/report` | New/WordBox projection (`BucketReport`) |
| POST | `/v1/words/mark-known` | record `marked_known` for the user |

`/v1/*` is the daemon↔cloud sync protocol; `/v1/*` MIRRORS the daemon's read/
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
curl -H 'Authorization: Bearer dev:me' localhost:8080/v1/words/ja/report

# With Postgres (Supabase):
export DATABASE_URL=postgres://...           # Supabase connection string
export SUPABASE_JWT_SECRET=...               # Project Settings → API → JWT secret
cargo run -p savi-cloud --features postgres  # applies migrations/0001_init.sql on boot
```

## Provision (Supabase)

1. Create a Supabase project.
2. **Connection string** — Settings → Database → Connection string → URI. Use
   the pooled host (`…pooler.supabase.com:6543`). → `DATABASE_URL`.
3. **JWT secret** — Settings → API → JWT Secret (HS256, legacy; valid even with
   the newer asymmetric keys). → `SUPABASE_JWT_SECRET`.
4. Copy `.env.example` → `.env` and fill those in. The schema
   (`migrations/0001_init.sql`) is applied automatically on boot.

Validate the real Postgres path (no app needed):

```bash
set -a && . ./crates/savi-cloud/.env && set +a
cargo test -p savi-cloud --features postgres --test postgres -- --nocapture
```

Then run the service against Supabase and exercise it with a real Supabase JWT
(grab one from your app's session, or the dashboard):

```bash
cargo run -p savi-cloud --features postgres
curl -H "authorization: Bearer $JWT" localhost:8080/v1/words/ja/report
```

## Deploy (Google Cloud Run)

The image builds savi-cloud from source (it embeds the IPADIC dictionary — no
external NLP runtime). Run everything from the **repo root**; first load your
Supabase creds so they're in the shell:

```bash
set -a && . ./crates/savi-cloud/.env && set +a        # SUPABASE_JWT_SECRET, DATABASE_URL

# 0. Project/region + one-time setup.
export PROJECT=<gcp-project>  REGION=<region>          # e.g. REGION=asia-southeast1
gcloud config set project "$PROJECT"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
gcloud artifacts repositories create savi --repository-format=docker --location="$REGION" 2>/dev/null || true
export IMG="$REGION-docker.pkg.dev/$PROJECT/savi/savi-cloud"

# 1. Build + push the image, server-side (no local Docker needed):
gcloud builds submit --config cloudbuild.yaml --substitutions _IMAGE="$IMG"
#    (local alternative:  docker build -f crates/savi-cloud/Dockerfile -t "$IMG" . && docker push "$IMG")

# 2. Deploy. The `^@@^` sets `@@` as the delimiter so the DATABASE_URL's commas/
#    special chars don't break --set-env-vars:
gcloud run deploy savi-cloud \
  --image "$IMG" --region "$REGION" --allow-unauthenticated --port 8080 \
  --set-env-vars "^@@^SUPABASE_JWT_AUD=authenticated@@SUPABASE_JWT_SECRET=$SUPABASE_JWT_SECRET@@DATABASE_URL=$DATABASE_URL"

# 3. Verify (the URL is printed by deploy):
export URL=$(gcloud run services describe savi-cloud --region "$REGION" --format='value(status.url)')
curl "$URL/health"                                              # -> ok
curl -H "authorization: Bearer $JWT" "$URL/v1/words/ja/report"  # $JWT = a real Supabase access token
```

`--allow-unauthenticated` only opens Cloud Run's network layer; **app auth is
the Supabase JWT on every `/v1/*` route** (the service fails to boot without
`SUPABASE_JWT_SECRET`). Then point clients at `$URL`: build the web app with
`VITE_SAVI_API_URL="$URL"`, and configure the daemon's sync client with the
same base URL. For a hardened setup, move the secret to Secret Manager
(`--set-secrets SUPABASE_JWT_SECRET=...:latest`) instead of an env var.
