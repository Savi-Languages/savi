# `POST /v2/media/subtitles`

> New here? See the [concepts primer](../README.md).

> Fetch + process ONE episode's — or one film's — subtitles (SV-30, widened to films SV-48). The unit of the client-driven staging pipeline: the UI calls this once per episode (its real progress bar) or once for a film, holds the returned payload(s), and finally posts them all to [`POST /v2/media/simulate`](./post-media-simulate.md). For a series episode, the user's own [cached upload](../database/subtitle_uploads.md) answers first when one exists; otherwise the file comes from OpenSubtitles under the user's own API keys. **OpenSubtitles downloads are never cached server-side** — by decision; only user uploads persist, and (for now) only for series episodes — see Behaviour. The rename from `/v2/shows/episode-subtitles`: this route now serves films too, so "episode" no longer fit.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/subtitles.rs::post_media_subtitles`

## Request

A series episode:

```json
{ "lang": "es", "mediaType": "tv", "tmdbId": 70523, "seasonNumber": 1, "episodeNumber": 3 }
```

A film:

```json
{ "lang": "es", "mediaType": "movie", "tmdbId": 1417 }
```

| Field | Notes |
| --- | --- |
| `mediaType` | `"tv"` or `"movie"`. **Omit = `"tv"`** (mirrors `POST /v2/media/simulate`'s default), but a `"tv"` request must still carry `seasonNumber`+`episodeNumber` — see Response. |
| `seasonNumber`, `episodeNumber` | Required when `mediaType` is `"tv"`. Absent (or ignored, if sent) for `"movie"` — a film has no season/episode concept, and OpenSubtitles' own `Movie` query arm omits those params entirely rather than sending zeros (`crates/savi-cloud/src/opensubs.rs`). |

## Response

The status vocabulary is part of the contract — the UI branches on it before any generic error copy:

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below — the per-title payload. |
| `400 Bad Request` | `mediaType` is `"tv"` but `seasonNumber`/`episodeNumber` is missing, or `mediaType` is neither `"tv"` nor `"movie"`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | OpenSubtitles has no subtitles for this episode/film + language → the UI offers the [upload fallback](./post-media-parse-subtitles.md). |
| `412 Precondition Failed` | The user has NO OpenSubtitles key stored **and** (for a series episode) no cached upload — the key is only required when the provider is actually needed. → the UI prompts with a button to Settings. |
| `429 Too Many Requests` | Every stored key has hit its daily download quota; the message carries the reset instant (UTC midnight). Add another key to continue now. |
| `501 Not Implemented` | No analyzer for `lang`. |
| `502 Bad Gateway` | OpenSubtitles transport/HTTP trouble, or an unparseable file — retryable, never quota-related. |

```json
{
  "episodeNumber": 3,
  "lemmaCounts": [ { "lemma": "castillo", "count": 2 }, { "lemma": "hablar", "count": 1 } ],
  "tokenCount": 4231,
  "speakingMs": 1481000,
  "cueCount": 612,
  "subtitleFileName": "Dark.S01E03.es.srt",
  "source": "opensubtitles"
}
```

A film's payload reports `"episodeNumber": 1` by convention — the same "one element" shape [`POST /v2/media/simulate`](./post-media-simulate.md) expects in a movie's `episodes` array.

| Field | Notes |
| --- | --- |
| `lemmaCounts` | Analyzer-**reportable** lemma → occurrences (function words carry no tracked state and are absent). First-seen order — part of the simulation's deterministic input. Each entry also carries `midCueCount`/`midCueUpper`: occurrences NOT in cue-initial position (where Spanish capitalizes everything) and how many were capitalized anyway — the case evidence [`POST /v2/media/simulate`](./post-media-simulate.md) uses to spot character names the user never captured. |
| `tokenCount` | RAW whitespace tokens, function words included — the WPM numerator. Deliberately a different count from `lemmaCounts`. |
| `speakingMs` | Overlap-merged cue time (`savi-core subtitle::speaking_time_ms`) — silences excluded; the WPM denominator. NOT the daemon's padded condensing merge. |
| `source` | `"upload"` (series episode served from the user's [cached upload](../database/subtitle_uploads.md)) or `"opensubtitles"`. |

**Closed-caption scrubbing.** Before tokenizing, cue text is stripped of CC furniture: bracketed/parenthesised annotations (`[risas]`, `(SUSPIRA)`, `[Marcelo]` speaker attributions) and ALL-CAPS speaker labels (`LUPE:`). None of it is dialogue — a real `es[cc]` season carried 490 such annotations, inflating exposure counts and depressing known-% with words nobody spoke. `tokenCount` counts the scrubbed text, so WPM measures speech. Applies to [`parse-subtitles`](./post-media-parse-subtitles.md) uploads identically.

## Behaviour

- **Upload-first, series episodes only.** After the analyzer check, a [`subtitle_uploads`](../database/subtitle_uploads.md) row matching (user, `lang`, `tmdbId`, `seasonNumber`, `episodeNumber`) answers immediately: the raw cached file is re-parsed with the *current* analyzer, no key is required, and no quota is spent. **A film query skips this cache entirely** — `subtitle_uploads` is keyed by season+episode, which a movie has neither of; there is no per-user upload cache for films yet (out of scope for SV-48, tracked in the design doc). A cache miss (or any movie query) proceeds to the key check + OpenSubtitles.
- **Key rotation.** Keys are tried oldest-first, skipping any with `exhaustedUntilMs > now`. A quota response from OpenSubtitles (HTTP 406 or 429) marks that key exhausted until the next UTC midnight ([`api_keys`](../database/api_keys.md)) and moves to the next key. Transport failures answer 502 immediately and never mark a key — a blip must not burn a day of quota bookkeeping.
- Lookup: for a `"tv"` query, `GET /subtitles?parent_tmdb_id&season_number&episode_number&languages`; for `"movie"`, `GET /subtitles?tmdb_id&languages` (no season/episode params at all — OpenSubtitles would treat `season_number=0` as a real filter matching nothing). Then: best file by download count (crowd-vetted sync) → `POST /download` (the metered call) → fetch the link. Blocking `ureq` on `spawn_blocking`.
- The analyzer check runs FIRST — an unsupported language must not consume download quota.

## Related

- [`POST /v2/shows/episode-subtitles`](./post-shows-episode-subtitles.md) — the legacy TV-only alias (same route, different name and body shape)
- [`POST /v2/media/parse-subtitles`](./post-media-parse-subtitles.md) — the upload fallback with the same response shape
- [`api_keys`](../database/api_keys.md), [`GET /v2/api-keys`](./get-api-keys.md)
- [`../show-simulation.md`](../learning/show-simulation.md) — what the payload feeds
