# `GET /v2/posters`

> New here? See the [concepts primer](../README.md).

> Cached show artwork for the Re-listen grid (SV-22). Returns a **CDN URL, never image bytes**.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/posters.rs::get_posters`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `showKey` | string | **yes** | The **cache** key: `"netflix:80209013"` where a stable platform id exists, else `"name:<lowercased cleaned title>"`. |
| `title` | string | **yes** | What to search TMDB for. Send the **already-cleaned** display label — `episodeDisplay.cleanTitle` strips `SxxEyy`, `[CC]`, `.nfimsc` and the Netflix track-label tail, and display naming is the client's job, not the server's. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below. `posterUrl` is `null` when nothing matched — **not** an error. |
| `400 Bad Request` | Blank `showKey` or `title`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | No `TMDB_READ_TOKEN` on this deployment. Clients fall back to a generated tile. |

```json
{
  "posterUrl": "https://image.tmdb.org/t/p/w500/abc.jpg",
  "backdropUrl": "https://image.tmdb.org/t/p/w500/def.jpg",
  "title": "Go! Live Your Way",
  "year": 2019,
  "tmdbId": 83121
}
```

| Field | Notes |
| --- | --- |
| `tmdbId` | TMDB's id for the match, `null` on a miss. Added in SV-30: it is the join key between a library show and the show-selector's simulations — the dynamic speech-speed threshold maps "shows watched recently" to their simulated words-per-minute through it. |

## Behaviour

- **A URL, never bytes.** TMDB images sit on a public CDN, so the browser fetches them directly and Savi stays out of the media path — the same posture the Drive broker takes with audio.
- **The key never leaves the cloud.** `TMDB_READ_TOKEN` is read only in `PosterState::from_env` and is never sent to a client or bundled into the desktop binary (hard constraint #4). Absent → `501`.
- **Cached globally, not per user** (see [`show_posters`](../database/show_posters.md)). A poster is a fact about the show, so one lookup serves everyone.
- **Misses are cached too**, on a shorter TTL (7 days vs 90). Without negative caching, a show TMDB has never heard of would re-query on every render of the grid, forever. The shorter TTL exists because an unmatched show may simply not have been added to TMDB yet.
- **An upstream failure is NOT cached as a miss.** A transient 503 answers `200` with `posterUrl: null` and leaves the cache untouched, so the next render retries — caching it would suppress retries for a week over a blip.
- **TV is searched before film.** Nearly everything the extension captures from a streaming service is a series, and searching films first mis-resolves a series that shares its name with one.
- Lookups run on `spawn_blocking` (blocking `ureq`), like the `/v2/ai` routes.

## Related

- [`show_posters`](../database/show_posters.md) — the cache table
- `packages/ui/src/lib/showTile.ts` — the generated tile every failure path falls back to, and the keyless YouTube thumbnail that skips this route entirely
