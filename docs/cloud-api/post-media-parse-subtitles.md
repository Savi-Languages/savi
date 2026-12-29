# `POST /v2/media/parse-subtitles`

> New here? See the [concepts primer](../README.md).

> The upload fallback (SV-30): process a user-supplied SRT, WebVTT or TTML/DFXP file into the same per-episode payload [`POST /v2/media/subtitles`](./post-media-subtitles.md) returns — for episodes OpenSubtitles doesn't have. When the request carries the episode's identity (`tmdbId` + `seasonNumber`), the raw file is also cached ([`subtitle_uploads`](../database/subtitle_uploads.md)) so season re-runs never re-prompt for it. **This route and [`POST /v2/shows/parse-subtitles`](./post-shows-parse-subtitles.md) are the same handler, unchanged shape** — see the [alias table](./README.md#legacy-v2shows-aliases-sv-48). There is no film-upload identity yet (a movie has no `seasonNumber`/`episodeNumber` to key a cache on); a film upload always parses one-shot.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/subtitles.rs::post_parse_subtitles`

## Request

```json
{ "lang": "es", "episodeNumber": 3, "fileName": "ep3.srt", "content": "<raw SRT / WebVTT / TTML text>", "tmdbId": 70523, "seasonNumber": 1 }
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `content` | string | **yes** | The file's text, ≤ 2 MB. (The route carries a 4 MiB body limit for the JSON envelope.) |
| `fileName` | string | no | Echoed back as `subtitleFileName`. |
| `tmdbId`, `seasonNumber` | number | no | With BOTH present, the validated file is cached under (user, `lang`, `tmdbId`, `seasonNumber`, `episodeNumber`) — replace on re-upload — and future [subtitle fetches](./post-media-subtitles.md) for that episode serve it. Absent — which is always true for a film, which has no `seasonNumber` — the parse is one-shot; nothing persists. |

For a film, send `episodeNumber: 1` by the same convention [`POST /v2/media/subtitles`](./post-media-subtitles.md) and [`POST /v2/media/simulate`](./post-media-simulate.md) use, and omit `tmdbId`/`seasonNumber` (there is nothing to cache under yet).

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Same payload shape as [`POST /v2/media/subtitles`](./post-media-subtitles.md), with `source: "upload"`. |
| `400 Bad Request` | Unparseable file, no usable cues, or oversized content. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | No analyzer for `lang`. |

## Behaviour

- Same tolerant parser (savi-core `subtitle::parse_subtitles`) and the same processing as the fetch route, so uploaded and fetched episodes are indistinguishable to the simulation. **Three formats, detected by content, never by extension** (real libraries mislabel files, so a VTT named `.srt` is fine):
  - **SRT** and **WebVTT** — mixed decimal separators, BOM, cue ids, hour-optional timestamps, inline tags stripped.
  - **TTML / DFXP** — the XML timed-text family, including Netflix `.xml` sidecars: `<p begin= end=>` (or `dur=`), clock *and* offset timing (`66050000t` against `ttp:tickRate`, `10s`, `250ms`), XML entities decoded, and `<br/>`-separated spans joined with a space rather than welded together. Added after Netflix was found shipping TTML for two episodes of a series and WebVTT for the other thirteen.
- ASS/SSA is still unsupported; such a file yields the `400` below rather than silent nonsense.
- A parse failure here is a `400` (the user picked the file); the fetch route maps the same failure to `502` (OpenSubtitles sent it).
- Caching happens AFTER validation, so only files that actually parse are ever served back from the cache. Raw content is stored (not the parsed payload): re-runs re-parse with the current analyzer, so lemmatization improvements propagate to old uploads.
- **This route is also how a wrong upload is corrected** — posting a new file under the same identity replaces the cached one. There is no delete endpoint, so the client must keep that path reachable: the run list offers *replace* on every `source: "upload"` episode and pauses before simulating when any episode came from the cache (see [`subtitle_uploads`](../database/subtitle_uploads.md)).

## Related

- [`POST /v2/shows/parse-subtitles`](./post-shows-parse-subtitles.md) — the legacy alias
- [`POST /v2/media/subtitles`](./post-media-subtitles.md), [`POST /v2/media/simulate`](./post-media-simulate.md)
