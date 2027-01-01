# savi-cloud HTTP API

> New here? See the [concepts primer](../README.md) for the vocabulary (Level 1/2, surface vs lemma, encounters/actions, buckets, the two backends).

Per-endpoint reference for the all-Rust (axum) cloud — the source-of-truth API defined in `crates/savi-cloud`. Routes are registered in `crates/savi-cloud/src/lib.rs::build_router`; general handlers are organized in `crates/savi-cloud/src/routes/`, with feature modules such as `crates/savi-cloud/src/reading.rs` and `crates/savi-cloud/src/reading/` owning their route logic.

## Endpoints

See [background vocabulary preparation](./review-preparation.md) for the worker lifecycle.

| Method | Path | Purpose | Doc |
| --- | --- | --- | --- |
| `POST` | `/v2/study/episode` | Annotate a transcript. | [Episode analysis](./post-study-episode.md) |
| `POST` | `/v2/study/coverage` | Refresh vocabulary labels for saved terms. | [Conditional coverage](./post-study-coverage.md) |
| `GET` | `/v2/watch-review` | Read sentence reviews and decisions. | [get-watch-review.md](./get-watch-review.md) |
| `POST` | `/v2/watch-review/scene` | Search scenes or request speaking feedback. | [post-watch-review-scene.md](./post-watch-review-scene.md) |
| `POST` | `/v2/watch-review` | Save a sentence for review. | [post-watch-review.md](./post-watch-review.md) |
| `PUT` | `/v2/watch-review/{id}` | Update a sentence review. | [put-watch-review-id.md](./put-watch-review-id.md) |
| `POST` | `/v2/targets/check` | Fresh account-scoped mining eligibility. | [post-targets-check.md](./post-targets-check.md) |
| `GET` | `/v2/health` | Liveness probe (no auth). | [get-health.md](./get-health.md) |
| `GET` | `/v2/episodes/{tmdb}/{season}/{episode}/targets` | Prepare an account-specific attention list from public subtitles. | [get-episode-targets.md](./get-episode-targets.md) |
| `GET` | `/v2/info` | Build info: global semver + git SHA + built-at (no auth). | [get-info.md](./get-info.md) |
| `GET` | `/v2/reading` | List the signed-in account's library. | [get-reading.md](./get-reading.md) |
| `POST` | `/v2/reading` | Import a Reading document. | [post-reading.md](./post-reading.md) |
| `GET` | `/v2/reading/{id}` | Load a document and its saved progress. | [get-reading-id.md](./get-reading-id.md) |
| `PUT` | `/v2/reading/{id}` | Save progress against the last known version. | [put-reading-id.md](./put-reading-id.md) |
| `GET` | `/v2/reading/{id}/evidence` | Page through vocabulary evidence by sentence. | [get-reading-id-evidence.md](./get-reading-id-evidence.md) |
| `POST` | `/v2/events` | Idempotent batch ingest of encounters + actions + reviews (push-only). | [post-events.md](./post-events.md) |
| `POST` | `/v2/events/heard` | Tokenize a line's text + record exposure (Drive-sourced playback). | [post-events-heard.md](./post-events-heard.md) |
| `POST` | `/v2/events/heard-once` | Require a stable playback ID for Android retries. | [post-events-heard.md](./post-events-heard.md#android-uploads-across-upgrades) |
| `GET` | `/v2/words/{lang}/report` | New / WordBox vocabulary report, computed via savi-core. | [get-words-lang-report.md](./get-words-lang-report.md) |
| `GET` | `/v2/words/{lang}/buckets` | Known-inclusive per-lemma bucket map (glossing / SV-13). | [get-words-lang-buckets.md](./get-words-lang-buckets.md) |
| `POST` | `/v2/words/{lang}/warm` | Fold this user+language's projection now, so the first gloss of a video doesn't pay for it. | [post-words-lang-warm.md](./post-words-lang-warm.md) |
| `GET` | `/v2/words/{lang}/distribution` | Lexical coverage by frequency band (Nation). | [get-words-lang-distribution.md](./get-words-lang-distribution.md) |
| `GET` | `/v2/words/{lang}/list` | Browsable word list — searched, filtered, sorted, paged. | [get-words-lang-list.md](./get-words-lang-list.md) |
| `POST` | `/v2/words/{lang}/history` | Look up recent encounters and ratings for a word. | [Word history](./post-words-lang-history.md) |
| `POST` | `/v2/words/{lang}/history/clear` | Clear the account timeline for one word. | [Clear timeline](./post-words-lang-history-clear.md) |
| `GET` | `/v2/history/sessions` | Account-scoped history for import deduplication, at most 31 days per request. | [get-history-sessions.md](./get-history-sessions.md) |
| `POST` | `/v2/ai/transcribe` | Speech to text for scene practice; audio is never stored. | [post-ai-transcribe.md](./post-ai-transcribe.md) |
| `POST` | `/v2/chat/sessions` | Save (or replace) a situation-practice scene's head. | [post-chat-sessions.md](./post-chat-sessions.md) |
| `POST` | `/v2/chat/sessions/{id}/turns` | Append one turn to a saved scene. | [post-chat-sessions-id-turns.md](./post-chat-sessions-id-turns.md) |
| `GET` | `/v2/chat/sessions` | The resume list — scene metadata, newest first. | [get-chat-sessions.md](./get-chat-sessions.md) |
| `GET` | `/v2/chat/sessions/{id}` | One scene: its head and every turn, for reopening it. | [get-chat-sessions-id.md](./get-chat-sessions-id.md) |
| `DELETE` | `/v2/chat/sessions/{id}` | Remove a scene and its transcript. | [delete-chat-sessions-id.md](./delete-chat-sessions-id.md) |
| `GET` | `/v2/stats/engagement` | Engaged learning time in UTC buckets, by activity kind. | [get-stats-engagement.md](./get-stats-engagement.md) |
| `GET` | `/v2/stats/personal` | Read measured time and current vocabulary and review counts. | [Personal stats](./get-stats-personal.md) |
| `GET` | `/v2/posters` | Cached show artwork (TMDB) for the Re-listen grid. | [get-posters.md](./get-posters.md) |
| `GET` | `/v2/words/{lang}/proficiency` | Per-lemma proficiency `[0,1]` — the SV-20 glossing-decision signal. | [get-words-lang-proficiency.md](./get-words-lang-proficiency.md) |
| `POST` | `/v2/words/mark-known` | Record a one-tap "I know this" as a `marked_known` action. | [post-words-mark-known.md](./post-words-mark-known.md) |
| `POST` | `/v2/tokenize` | Split a review sentence into selectable words. | [post-tokenize.md](./post-tokenize.md) |
| `GET` | `/v2/dict/{lang}/{term}` | Look up a word and its kanji. | [get-dict-lang-term.md](./get-dict-lang-term.md) |
| `POST` | `/v2/review/card` | Look up, preview or enrich a Japanese word card. | [post-review-card.md](./post-review-card.md) |
| `GET` | `/v2/review/{lang}/session` | Assemble an urgency-ranked review session (SV-20 reviewer). | [get-review-lang-session.md](./get-review-lang-session.md) |
| `GET` | `/v2/review/{lang}/overview` | Review backlog + urgency histogram (SV-22 Review page). | [get-review-lang-overview.md](./get-review-lang-overview.md) |
| `GET` | `/v2/reading` | List the current account's Reading library summaries. | [reading.md](./reading.md) |
| `POST` | `/v2/reading` | Create an immutable account-owned Reading document. | [reading.md](./reading.md) |
| `GET` | `/v2/reading/{id}` | Read one owned document and its progress. | [reading.md](./reading.md) |
| `PUT` | `/v2/reading/{id}` | Save Reading progress with optimistic version checks. | [reading.md](./reading.md) |
| `GET` | `/v2/reading/{id}/evidence` | Analyze a bounded passage page against current learning evidence. | [reading.md](./reading.md) |
| `GET` | `/v2/settings` | All mutable per-user settings (LWW), e.g. `audioSync`. | [get-settings.md](./get-settings.md) |
| `PUT` | `/v2/settings/{key}/if-version` | Save a mix only at the confirmed version. | [Conditional save](./put-settings-key-if-version.md) |
| `PUT` | `/v2/settings/{key}` | Last-write-wins upsert of one setting; returns the winning row. | [put-settings-key.md](./put-settings-key.md) |
| `GET` | `/v2/playback-positions/{episodeKey}` | Where the user left one re-listen episode (`null` = none). Key = SHA-256 hex. | [get-playback-positions-episode-key.md](./get-playback-positions-episode-key.md) |
| `PUT` | `/v2/playback-positions/{episodeKey}` | Last-write-wins upsert of a resume point; returns the winning row. | [put-playback-positions-episode-key.md](./put-playback-positions-episode-key.md) |
| `GET` | `/v2/review-worker/health` | Read the review worker status. | [get-review-worker-health.md](./get-review-worker-health.md) |
| `GET` | `/v2/watch-review/content` | Read a source manifest. | [get-watch-review-content.md](./get-watch-review-content.md) |
| `PUT` | `/v2/watch-review/content` | Update the content manifest. | [put-watch-review-content.md](./put-watch-review-content.md) |
| `GET` | `/v2/watch-review/vocabulary` | Read vocabulary evidence. | [get-watch-review-vocabulary.md](./get-watch-review-vocabulary.md) |
| `PUT` | `/v2/watch-review/baseline` | Import a one-time vocabulary baseline. | [put-watch-review-baseline.md](./put-watch-review-baseline.md) |
| `POST` | `/v2/watch-review/prepare` | Queue background preparation. | [post-watch-review-prepare.md](./post-watch-review-prepare.md) |
| `GET` | `/v2/watch-review/analysis/{id}` | Check an analysis job. | [get-watch-review-analysis-id.md](./get-watch-review-analysis-id.md) |
| `POST` | `/v2/watch-review/analysis/{id}` | Retry an eligible analysis job. | [post-watch-review-analysis-id.md](./post-watch-review-analysis-id.md) |
| `POST` | `/v2/watch-review/retry` | Retry eligible work. | [post-watch-review-retry.md](./post-watch-review-retry.md) |
| `POST` | `/v2/watch-review/reconcile` | Reconcile historical sources. | [post-watch-review-reconcile.md](./post-watch-review-reconcile.md) |
| `GET` | `/v2/watch-review/episodes` | Page the account's episode summaries or practice items. | [get-watch-review-episodes.md](./get-watch-review-episodes.md) |
| `POST` | `/v2/episode-recall/{key}` | Record the first view or an answer for an episode revision. | [Episode recall](./post-episode-recall-key.md) |
| `GET` | `/v2/watch-review/activity` | Read recent review decisions. | [get-watch-review-activity.md](./get-watch-review-activity.md) |
| `PUT` | `/v2/watch-review/knowledge` | Store a timestamped Anki evidence snapshot for AI watch-review decisions. | [put-watch-review-knowledge.md](./put-watch-review-knowledge.md) |
| `GET` | `/v2/watch-review/knowledge?lang={lang}` | Read the timestamp and entry count of the current account snapshot. | [get-watch-review-knowledge.md](./get-watch-review-knowledge.md) |
| `GET` | `/v2/api-keys` | The user's own third-party API keys (OpenSubtitles), raw, oldest first. | [get-api-keys.md](./get-api-keys.md) |
| `POST` | `/v2/api-keys` | Store one user key (multiple per provider = quota rotation). | [post-api-keys.md](./post-api-keys.md) |
| `DELETE` | `/v2/api-keys/{id}` | Remove one stored key. | [delete-api-keys-id.md](./delete-api-keys-id.md) |
| `GET` | `/v2/media/search` | TMDB search over TV or movie (`type=tv\|movie`) for the media-selector picker (SV-30, widened SV-48). | [get-media-search.md](./get-media-search.md) |
| `GET` | `/v2/media/tv/{tmdbId}/season/{n}` | Show detail (genres, rating) + one season's episodes/runtimes. | [get-media-tv-season.md](./get-media-tv-season.md) |
| `GET` | `/v2/media/movie/{tmdbId}` | A film's detail: title, runtime, genres, rating, poster (SV-48). | [get-media-movie.md](./get-media-movie.md) |
| `POST` | `/v2/media/subtitles` | Fetch + process one episode's or film's OpenSubtitles subtitles (key rotation; nothing persisted). | [post-media-subtitles.md](./post-media-subtitles.md) |
| `POST` | `/v2/media/parse-subtitles` | Process an uploaded SRT/VTT/TTML into the same per-title payload. | [post-media-parse-subtitles.md](./post-media-parse-subtitles.md) |
| `POST` | `/v2/media/simulate` | Run the FSRS simulation (combined + counterfactual) for a show or film; persist + answer detail. | [post-media-simulate.md](./post-media-simulate.md) |
| `GET` | `/v2/media/simulations` | The watchlist: simulation summaries for one language, newest first. | [get-media-simulations.md](./get-media-simulations.md) |
| `GET` | `/v2/media/simulations/{id}` | One simulation's full detail incl. gained-lemma distribution. | [get-media-simulations-id.md](./get-media-simulations-id.md) |
| `DELETE` | `/v2/media/simulations/{id}` | Remove one watchlist row (children cascade). | [delete-media-simulations-id.md](./delete-media-simulations-id.md) |
| `GET` | `/v2/shows/search` | **Legacy alias** (TV-only, `query` not `q`) of `/v2/media/search`. | [get-shows-search.md](./get-shows-search.md) |
| `GET` | `/v2/shows/{tmdbId}/season/{n}` | **Legacy alias** of `/v2/media/tv/{tmdbId}/season/{n}` — same handler. | [get-shows-season.md](./get-shows-season.md) |
| `POST` | `/v2/shows/episode-subtitles` | **Legacy alias** (TV-only) of `/v2/media/subtitles`. | [post-shows-episode-subtitles.md](./post-shows-episode-subtitles.md) |
| `POST` | `/v2/shows/parse-subtitles` | **Legacy alias** of `/v2/media/parse-subtitles` — same handler, unchanged shape. | [post-shows-parse-subtitles.md](./post-shows-parse-subtitles.md) |
| `POST` | `/v2/shows/simulate` | **Legacy alias** of `/v2/media/simulate` — same handler; `mediaType` defaults to `"tv"` when omitted. | [post-shows-simulate.md](./post-shows-simulate.md) |
| `GET` | `/v2/shows/simulations` | **Legacy alias** of `/v2/media/simulations` — same handler. | [get-shows-simulations.md](./get-shows-simulations.md) |
| `GET` | `/v2/shows/simulations/{id}` | **Legacy alias** of `/v2/media/simulations/{id}` — same handler. | [get-shows-simulations-id.md](./get-shows-simulations-id.md) |
| `DELETE` | `/v2/shows/simulations/{id}` | **Legacy alias** of `/v2/media/simulations/{id}` — same handler. | [delete-shows-simulations-id.md](./delete-shows-simulations-id.md) |
| `GET` | `/v2/shows/{tmdb}/season/{season}/targets` | Rules-only cached season targets and five watchlist words. | [get-season-targets.md](./get-season-targets.md) |
| `POST` | `/v2/ai/research` | Web research with provider citations for numbering review. | [post-ai-research.md](./post-ai-research.md) |
| `POST` | `/v2/ai/chat` | Proxy an LLM completion through the multi-provider chain (cloud holds the keys). | [post-ai-chat.md](./post-ai-chat.md) |
| `POST` | `/v2/ai/translate` | Translate text — DeepL first, LLM fallback (cloud holds the keys). | [post-ai-translate.md](./post-ai-translate.md) |
| `POST` | `/v2/gloss` | Per-line glossing decision: lemmatize, decide vs. proficiency, translate survivors. | [post-gloss.md](./post-gloss.md) |
| `POST` | `/v2/drive/oauth/start` | Begin connecting the user's Google Drive; returns the consent URL. | [post-drive-oauth-start.md](./post-drive-oauth-start.md) |
| `GET` | `/v2/drive/oauth/callback` | Google's browser redirect target (no JWT — state-nonce authed); stores the link **unconfirmed**. | [get-drive-oauth-callback.md](./get-drive-oauth-callback.md) |
| `POST` | `/v2/drive/confirm` | Approve the pending link after seeing its Google account (CSRF defense). | [post-drive-confirm.md](./post-drive-confirm.md) |
| `GET` | `/v2/drive/token` | Mint a short-lived Drive access token for any signed-in device. | [get-drive-token.md](./get-drive-token.md) |
| `GET` | `/v2/drive/status` | Is Drive connected for this user? | [get-drive-status.md](./get-drive-status.md) |
| `DELETE` | `/v2/drive` | Disconnect: revoke at Google + forget the refresh token. | [delete-drive.md](./delete-drive.md) |

## Two route families

- **Sync — `POST /v2/events` (push-only).** The *whole* sync protocol: an append-only event log, idempotent on the client-generated UUID. There is no pull and no cursor — clients read derived state from the report endpoint below. Derived (Level-2) state is never synced; it is recomputed from these events.
- **Read/write — `/v2/words/...` (the report + mark-known).** The cloud is the **sole source of truth + Level-2 engine**: web AND desktop read `GET /v2/words/{lang}/report` from here, and `POST /v2/words/mark-known` writes here. Reads are computed through savi-core's `report_over` — the same Level-2 code, run in the cloud.

These two families are only the **overlapping** routes. The cloud is a small subset of the daemon's surface (see the primer's [two backends](../README.md#the-two-backends)): the daemon additionally serves the episode / take / capture / dict / kanji / Anki routes. So the shared UI's calls match across backends only for the routes both expose — not the whole API.

## Auth

Every endpoint except `/v2/health`, `/v2/info`, and `/v2/drive/oauth/callback` requires a Supabase-issued JWT forwarded as `Authorization: Bearer <jwt>`. (The OAuth callback is Google redirecting the user's *browser* — it is authenticated by its single-use `state` nonce instead; see [get-drive-oauth-callback.md](./get-drive-oauth-callback.md).) The cloud owns no sessions: it only **verifies** the token (HS256, via the Supabase project's JWT secret) and reads the `sub` claim as the user id (`crates/savi-cloud/src/auth.rs`, the `AuthUser` extractor). A missing or invalid token yields `401 Unauthorized` with a `{ "error": "<message>" }` body. (A `Dev` auth mode trusting `dev:<user-id>` tokens exists for tests/local dev only — never enabled in production.)

## Legacy `/v2/shows/*` aliases (SV-48)

The media selector was originally TV-only (`/v2/shows/*`, SV-30). SV-48 widened it to films under a media-type-neutral `/v2/media/*` namespace, and kept every `/v2/shows/*` route alive — shipped desktop builds call them and must keep working byte-identically. Most legacy routes are literally the **same handler function**, registered at both paths; only search and subtitles-fetch get their own thin legacy handler, because their request shape (`query` vs `q`+`type`, and TV-only vs `mediaType`) differs enough that one handler can't serve both without changing the old contract.

| legacy | delegates to | same handler? |
| --- | --- | --- |
| `GET /v2/shows/search` | `GET /v2/media/search?type=tv` | no — different query param names |
| `GET /v2/shows/{id}/season/{n}` | `GET /v2/media/tv/{id}/season/{n}` | **yes** |
| `POST /v2/shows/episode-subtitles` | `POST /v2/media/subtitles` (`mediaType: "tv"`, `Episode` arm) | no — different body shape |
| `POST /v2/shows/parse-subtitles` | `POST /v2/media/parse-subtitles` | **yes** — shape never changed |
| `POST /v2/shows/simulate` | `POST /v2/media/simulate` | **yes** — literally the same handler at both paths; `mediaType` defaults to `"tv"` when the body omits it (every shipped client), but an explicit `mediaType: "movie"` posted to this path is honored too |
| `GET /v2/shows/simulations[/{id}]` | `GET /v2/media/simulations[/{id}]` | **yes** |
| `DELETE /v2/shows/simulations/{id}` | `DELETE /v2/media/simulations/{id}` | **yes** |

Removal is tracked as its own issue, not left to memory (see `docs/architecture/decisions/2026-08-29-media-simulation-design.md`'s Risks section) — only once every shipped desktop build is ≥ 0.53 — the release that introduced `/v2/media/*`, and so the first whose clients no longer need these aliases.

## Errors

Every non-2xx response carries the same JSON object:

```json
{ "error": "no configured model is available — …", "component": "cloud.ai", "code": "ai_chain_failed" }
```

- **`error`** is unchanged from before this convention, so a client that has never heard of the other two behaves exactly as it did.
- **`component`** and **`code`** are the pair a client shows and a bug report quotes. `code` is explicit where a handler names one and otherwise derived from the status (`bad_request`, `unauthorized`, `not_found`, `too_large`, `rate_limited`, `not_configured`, `upstream_failed`, `unavailable`, `internal`), so **no error is ever anonymous**.
- Every error logs one line to stderr on its way out — Cloud Logging in production, the terminal in dev — at `INFO` for 4xx (the caller's mistake), `WARNING` for 502/503, `ERROR` for the rest. The log line may carry detail the analytics pipe may not: it is our own log, not a third party's.

Clients turn this into the repo-wide fault object (CLAUDE.md → Errors); `packages/ui`'s `ApiError` reads `component`/`code` off the body and `toSaviError` makes the server's pair the root cause, under whatever the calling layer was trying to do.

## Caching

Every response carries `Cache-Control: no-store` (stamped by an outermost router layer, `crates/savi-cloud/src/lib.rs::stamp_no_store`). The Firebase `/v2` proxy fronts this API with a CDN; API responses are per-user and must never be cached — an unstamped transient error once got edge-cached and outlived its fix.

## Related

- `../database/` — table docs for `token_encounters` and `learning_actions` (schema: `crates/savi-cloud/migrations/0001_init.sql`)
- `../immersion-loop-design.md` — bucket semantics (New / WordBox / Known) behind the words report
