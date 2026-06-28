# savi-cloud HTTP API

> New here? See the [concepts primer](../README.md) for the vocabulary (Level 1/2, surface vs lemma, encounters/actions, buckets, the `seq` cursor, the two backends).

Per-endpoint reference for the all-Rust (axum) cloud — the source-of-truth API defined in `crates/savi-cloud`. Routes are registered in `crates/savi-cloud/src/lib.rs::build_router`; handlers live in `crates/savi-cloud/src/routes.rs`.

## Endpoints

| Method | Path | Purpose | Doc |
| --- | --- | --- | --- |
| `GET` | `/health` | Liveness probe (no auth). | [get-health.md](./get-health.md) |
| `POST` | `/v1/events` | Idempotent batch ingest of encounters + actions. | [post-events.md](./post-events.md) |
| `GET` | `/v1/events?since=<seq>` | Pull this user's events after a cursor, ordered by `seq`. | [get-events.md](./get-events.md) |
| `GET` | `/v1/words/{lang}/report` | New / WordBox vocabulary report, computed via savi-core. | [get-words-lang-report.md](./get-words-lang-report.md) |
| `POST` | `/v1/words/mark-known` | Record a one-tap "I know this" as a `marked_known` action. | [post-words-mark-known.md](./post-words-mark-known.md) |

## Two route families

- **Sync — `POST /v1/events` + `GET /v1/events?since=<seq>` (daemon↔cloud).** The *whole* sync protocol: an append-only event log, idempotent on the client-generated UUID, ordered by a server-assigned monotonic `seq`. Derived (Level-2) state is never synced — it is recomputed from these events.
- **Read/write — `/v1/words/...` (the report + mark-known).** `GET /v1/words/{lang}/report` and `POST /v1/words/mark-known` intentionally match the daemon's own routes so the shared UI's `ApiClient` can hit either backend on those calls. Reads are computed in the cloud through savi-core's `report_over` — the SAME Level-2 code the daemon runs locally — so reports never diverge.

These two families are only the **overlapping** routes. The cloud is a small subset of the daemon's surface (see the primer's [two backends](../README.md#the-two-backends)): the daemon additionally serves the episode / take / capture / dict / kanji / Anki routes. So the shared UI's calls match across backends only for the routes both expose — not the whole API.

## Auth

Every endpoint except `/health` requires a Supabase-issued JWT forwarded as `Authorization: Bearer <jwt>`. The cloud owns no sessions: it only **verifies** the token (HS256, via the Supabase project's JWT secret) and reads the `sub` claim as the user id (`crates/savi-cloud/src/auth.rs`, the `AuthUser` extractor). A missing or invalid token yields `401 Unauthorized` with a `{ "error": "<message>" }` body. (A `Dev` auth mode trusting `dev:<user-id>` tokens exists for tests/local dev only — never enabled in production.)

## Related

- `../database/` — table docs for `token_encounters` and `learning_actions` (schema: `crates/savi-cloud/migrations/0001_init.sql`)
- `../immersion-loop-design.md` — bucket semantics (New / WordBox / Known) behind the words report
