# savi-cloud

The all-Rust source-of-truth API (CLAUDE.md restructure). Stores the
append-only event log in Postgres, serves event sync, and computes Level-2
projections for thin web/mobile clients using **the same savi-core code the
daemon runs** — so reports never diverge.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET  | `/v2/health` | liveness (no auth) |
| GET  | `/v2/info` | build info: global semver + git SHA + built-at (no auth) |
| POST | `/v2/events` | idempotent batch ingest (`EventBatch`) → `PushResponse` |
| GET  | `/v2/words/{lang}/report` | New/WordBox projection (`BucketReport`) |
| POST | `/v2/words/mark-known` | record `marked_known` for the user |

The cloud is the **sole source of truth + Level-2 engine**: web AND desktop read
words from here. Sync is **push-only** — clients (the web app, and the desktop
draining the daemon's local outbox) `POST /v2/events` under the user's token;
there is no pull and no cursor. All routes require
`Authorization: Bearer <supabase-jwt>`. Read endpoints still to add (same fetch →
savi-core shape): synthesis, word detail (`/v2/words/{lang}/{term}`),
review-due, stats/today.

## Auth

Supabase Auth issues the JWT; this service only **verifies** it and reads `sub`
as the user id. No sessions, no API keys in clients. Two modes, tried in order:

1. **Asymmetric (preferred)** — `SUPABASE_JWKS_URL`. Supabase signs with a
   private ECC/RSA key and publishes the matching **public** keys at the JWKS
   URL; the service fetches them and verifies ES256/RS256. **No signing secret
   lives here**, so a config leak can't forge tokens. Keys refresh hourly in the
   background, so signing-key rotation needs no restart. The algorithm is pinned
   to each key's declared `alg` (not the token header) to defeat alg-confusion.
2. **HS256 (legacy)** — `SUPABASE_JWT_SECRET`. One shared secret both signs and
   verifies; it is effectively a master key (anyone holding it can mint tokens
   for any user). Kept for the migration window; prefer JWKS.

Optionally set `SUPABASE_JWT_AUD` (default `authenticated`). Auth is
**fail-closed**: the service refuses to start unless one of the two is set (or
`SAVI_ALLOW_DEV_AUTH=1`, which enables **DEV auth** — `Bearer dev:<user-id>`,
local only, disables real authentication). With JWKS it also refuses to boot if
the JWKS endpoint is unreachable — never serve with no way to verify tokens.

## CORS

`build_router` applies a **scoped** CORS layer allowing this Firebase project's
own origins — the live site `https://savi-languages-prod.web.app` and its
preview channels `https://savi-languages-prod--<channel>.web.app` (+ the
`.firebaseapp.com` twins), https only, matched with an anchored predicate so
lookalikes never pass. It exists so a **web preview channel can call a PR's
tagged backend revision** cross-origin (production web uses the same-origin
Firebase `/v2` proxy and needs no CORS).

CORS here is **not** access control — every `/v2` route still requires a valid
JWT — it only governs which browser origins may read responses.
`allow_credentials` is deliberately **off**: auth is a Bearer header token, not a
cookie, so there is no ambient credential to protect, and a stray allowed origin
can at worst read unauthenticated responses. **Do not enable credentials** (nor
move auth to cookies) without revisiting this — that combination is the classic
cross-origin account-takeover vector. `is_allowed_web_origin` is unit-tested.

## Backends

A `Store` trait with two impls:

- **In-memory** (default build): zero dependencies, used by the test suite and
  local dev. `cargo test -p savi-cloud` runs the full HTTP suite with no DB.
- **Postgres** (`--features postgres`): Supabase Postgres via sqlx. A single
  `events_seq` sequence stamps both tables to order ingest; idempotency is the
  UUID primary key + `ON CONFLICT DO NOTHING`.

## Run locally

```bash
# No DB, dev auth (explicit opt-in — disables authentication, local only):
SAVI_ALLOW_DEV_AUTH=1 cargo run -p savi-cloud
curl -H 'Authorization: Bearer dev:me' localhost:8080/v2/words/ja/report

# No DB, REAL auth (JWKS is public — no secret needed). Real app logins verify;
# data is in-memory and resets on restart. The right mode for app-driven dev:
SUPABASE_JWKS_URL=https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json \
  cargo run -p savi-cloud

# With Postgres (Supabase):
export DATABASE_URL=postgres://...           # Supabase connection string
export SUPABASE_JWT_SECRET=...               # Project Settings → API → JWT secret
cargo run -p savi-cloud --features postgres  # applies migrations/0001_init.sql on boot
```

### The full dev stack (local cloud + dev web + dev desktop)

**Shorthand:** `pnpm dev:local:desktop` or `pnpm dev:local:web` does all of the
below in one command — it reuses a cloud already serving on :8080, else spawns
the in-memory one and stops it when the app exits. Append `--db` to run the
spawned cloud against the **real Supabase Postgres** instead (loads
`crates/savi-cloud/.env`; writes are live). See `scripts/dev-local.sh`. (To run
an app against the **deployed** cloud instead, use `pnpm dev:remote:desktop` /
`pnpm dev:remote:web` — the run.app URL is baked into those scripts.)

Manually, the pieces are:

1. **Cloud** — the JWKS + in-memory line above (or `--features postgres` after
   `set -a && . ./crates/savi-cloud/.env && set +a` to hit the real Supabase DB).
2. **Web** — the Vite dev server proxies `/v2` same-origin to
   `http://localhost:8080` (override: `SAVI_CLOUD_PROXY=<url>`), mirroring the
   production Firebase proxy — no CORS, no env change.
3. **Desktop** — `VITE_SAVI_API_URL` picks the cloud (process env beats
   `apps/desktop/.env.local`; restart to pick up env edits).

Both apps sign in with the real Supabase login either way; only the backend the
JWT is sent to changes.

**⚠ In-memory cloud eats outbox pushes.** The desktop's push loop drains the
daemon outbox into whatever cloud the app points at. Against the DEFAULT
(in-memory) local cloud, the push is acked — rows get marked `synced` — and the
events vanish when that cloud exits. Use `--db` (or `dev:remote:*`) whenever
captured events matter. Recovery is always possible because outbox rows are
never deleted: set `sync_status='pending'` again in the daemon SQLite
(`~/Library/Application Support/dev.leoncao.savi/savi.db`) and the next drain
re-pushes (idempotent on UUID — double-push is harmless).

## Provision (Supabase)

1. Create a Supabase project.
2. **Connection string** — Connect → **Session pooler** (`…pooler.supabase.com`
   port **5432**). → `DATABASE_URL`. Do NOT use the *transaction* pooler (6543):
   it multiplexes backends and collides with sqlx's prepared statements
   (`sqlx_s_N already exists`). The direct connection is IPv6-only, which Cloud
   Run's IPv4 egress can't reach — so the session pooler is the right choice.
3. **JWT verification** — Settings → JWT Keys. Confirm the current key is
   **asymmetric (ECC/RSA)**; use the JWKS URL
   `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`
   → `SUPABASE_JWKS_URL`. (Legacy fallback: the shared HS256 secret on the same
   page → `SUPABASE_JWT_SECRET`.)
4. Copy `.env.example` → `.env` and fill those in. The schema
   (`migrations/0001_init.sql`) is applied automatically on boot.

Validate the real Postgres path (no app needed):

```bash
set -a && . ./crates/savi-cloud/.env && set +a
cargo test -p savi-cloud --features postgres --test postgres -- --nocapture
```

**Troubleshooting: `pool timed out` on :5432 (locally) while :6543 connects.**
Check what the pooler host resolves to — if it's `198.18.x.x`, your machine's
proxy/VPN client is intercepting DNS (fake-IP mode) and its rules stall port
5432 while passing 6543. Add a DIRECT/bypass rule for
`*.pooler.supabase.com` in the proxy app (or disable it for local `--db`
work). The service itself refuses `:6543` at boot — the transaction pooler
multiplexes backends and breaks sqlx prepared statements
(`sqlx_s_N already exists` 500s). `examples/pgstat.rs` inspects
`pg_stat_activity` when you need to see who's holding backends.

Then run the service against Supabase and exercise it with a real Supabase JWT
(grab one from your app's session, or the dashboard):

```bash
cargo run -p savi-cloud --features postgres
curl -H "authorization: Bearer $JWT" localhost:8080/v2/words/ja/report
```

## Deploy (Google Cloud Run)

Production releases go through a PR merged into `main` and the repository's
[Cloud Run workflow](../../.github/workflows/deploy-cloud.yml). Follow the
[production deployment policy](../../docs/production-deployment.md).

Do not submit a local checkout to Cloud Build, run a local production deploy,
or move traffic to an unmerged revision. Manual workflow dispatch is limited
to retrying current `main`; failed CI must be fixed through a PR.

The workflow preserves existing runtime environment and secrets. Runtime
configuration, secret changes, provisioning, rollbacks and emergency exceptions
require a separately scoped infrastructure change under the deployment policy.
App authentication remains Supabase JWT verification; public network access
to Cloud Run does not bypass application authentication.
