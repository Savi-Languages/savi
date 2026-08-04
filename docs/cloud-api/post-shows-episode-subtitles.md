# `POST /v2/shows/episode-subtitles`

> New here? See the [concepts primer](../README.md).

> Fetch + process ONE episode's subtitles (SV-30). The unit of the client-driven staging pipeline: the UI calls this once per episode (its real progress bar), holds the returned payloads, and finally posts them all to [`POST /v2/shows/simulate`](./post-shows-simulate.md). The user's own [cached upload](../database/subtitle_uploads.md) answers first when one exists for the episode; otherwise the file comes from OpenSubtitles under the user's own API keys. **OpenSubtitles downloads are never cached server-side** — by decision; only user uploads persist.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::post_episode_subtitles`

## Request

```json
{ "lang": "es", "tmdbId": 70523, "seasonNumber": 1, "episodeNumber": 3 }
```

## Response

The status vocabulary is part of the contract — the UI branches on it before any generic error copy:

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below — the per-episode payload. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | OpenSubtitles has no subtitles for this episode + language → the UI offers the [upload fallback](./post-shows-parse-subtitles.md). |
| `412 Precondition Failed` | The user has NO OpenSubtitles key stored **and** no cached upload for this episode — the key is only required when the provider is actually needed. → the UI prompts with a button to Settings. |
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

| Field | Notes |
| --- | --- |
| `lemmaCounts` | Analyzer-**reportable** lemma → occurrences (function words carry no tracked state and are absent). First-seen order — part of the simulation's deterministic input. Each entry also carries `midCueCount`/`midCueUpper`: occurrences NOT in cue-initial position (where Spanish capitalizes everything) and how many were capitalized anyway — the case evidence [`POST /v2/shows/simulate`](./post-shows-simulate.md) uses to spot character names the user never captured. |
| `tokenCount` | RAW whitespace tokens, function words included — the WPM numerator. Deliberately a different count from `lemmaCounts`. |
| `speakingMs` | Overlap-merged cue time (`savi-core subtitle::speaking_time_ms`) — silences excluded; the WPM denominator. NOT the daemon's padded condensing merge. |
| `source` | `"upload"` (served from the user's [cached upload](../database/subtitle_uploads.md)) or `"opensubtitles"`. |

**Closed-caption scrubbing.** Before tokenizing, cue text is stripped of CC furniture: bracketed/parenthesised annotations (`[risas]`, `(SUSPIRA)`, `[Marcelo]` speaker attributions) and ALL-CAPS speaker labels (`LUPE:`). None of it is dialogue — a real `es[cc]` season carried 490 such annotations, inflating exposure counts and depressing known-% with words nobody spoke. `tokenCount` counts the scrubbed text, so WPM measures speech. Applies to [`parse-subtitles`](./post-shows-parse-subtitles.md) uploads identically.

## Behaviour

- **Upload-first.** After the analyzer check, a [`subtitle_uploads`](../database/subtitle_uploads.md) row matching (user, `lang`, `tmdbId`, `seasonNumber`, `episodeNumber`) answers immediately: the raw cached file is re-parsed with the *current* analyzer, no key is required, and no quota is spent. Only a cache miss proceeds to the key check + OpenSubtitles.
- **Key rotation.** Keys are tried oldest-first, skipping any with `exhaustedUntilMs > now`. A quota response from OpenSubtitles (HTTP 406 or 429) marks that key exhausted until the next UTC midnight ([`api_keys`](../database/api_keys.md)) and moves to the next key. Transport failures answer 502 immediately and never mark a key — a blip must not burn a day of quota bookkeeping.
- Lookup: `GET /subtitles?parent_tmdb_id&season_number&episode_number&languages` → best file by download count (crowd-vetted sync) → `POST /download` (the metered call) → fetch the link. Blocking `ureq` on `spawn_blocking`.
- The analyzer check runs FIRST — an unsupported language must not consume download quota.

## Related

- [`POST /v2/shows/parse-subtitles`](./post-shows-parse-subtitles.md) — the upload fallback with the same response shape
- [`api_keys`](../database/api_keys.md), [`GET /v2/api-keys`](./get-api-keys.md)
- [`../show-simulation.md`](../show-simulation.md) — what the payload feeds
