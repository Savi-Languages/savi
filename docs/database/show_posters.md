# Table: `show_posters`

> New here? See the [concepts primer](../README.md).

> Cached artwork lookups for the Re-listen shows grid (SV-22). Stores TMDB image **paths**, never image bytes.

- **Lives in:** cloud Postgres only (savi-cloud). No local mirror — artwork is decoration, and the daemon has no network access anyway.
- **Defined in:** `crates/savi-cloud/migrations/0006_show_posters.sql`
- **Status:** active
- **Append-only / mutable:** **mutable**, and deliberately so. This is a cache, not an event stream — a row is overwritten when its TTL lapses. Hard constraint #3 governs the event log; a derived cache is outside it.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `show_key` | TEXT | no | PRIMARY KEY. `"netflix:80209013"`, or `"name:<lowercased cleaned title>"` for a show with no platform id. |
| `title` | TEXT | yes | What was actually searched — kept so a bad match is debuggable. |
| `year` | INTEGER | yes | First air / release year. |
| `poster_path` | TEXT | yes | TMDB path (`/abc.jpg`); NULL when nothing matched. Prefixed with the CDN base at read time. |
| `backdrop_path` | TEXT | yes | As above, 16:9. |
| `tmdb_id` | BIGINT | yes | TMDB's id — the only stable handle on a match. |
| `tmdb_kind` | TEXT | yes | `tv` or `movie`. |
| `miss` | BOOLEAN | no (default `FALSE`) | This show was searched and nothing matched. See Semantics. |
| `fetched_at_ms` | BIGINT | no | Epoch ms (UTC) of the lookup. |

## Indexes

- `show_posters_pkey (show_key)` — the read path is always a point lookup.
- `idx_show_posters_fetched (fetched_at_ms)` — serves TTL sweeps.

## Semantics

- **No `user_id`, deliberately.** A show's poster is a fact about the show, not about a person, so one lookup serves every user and TMDB is queried once per show rather than once per show per account. The privacy cost is that the cloud learns *someone* watched a given show — which it already learns from `token_encounters.source` — and not who.
- **Negative caching.** `miss = TRUE` records "searched, found nothing". Without it, an unmatched show would hit TMDB on every render of the grid forever. Misses expire after **7 days** and hits after **90** (`posters::MISS_TTL_MS` / `HIT_TTL_MS`): artwork changes rarely, but a show absent from TMDB today may be added next week.
- **Upstream failures are never written.** A transient 5xx leaves the row untouched rather than being recorded as a miss, so the next request retries instead of being suppressed for a week.
- **Paths, not URLs, and never bytes.** The CDN base belongs to the read path, so changing it doesn't require rewriting the table.

## Related

- [`GET /v2/posters`](../cloud-api/get-posters.md) — the only reader/writer
