# `POST /v2/shows/parse-subtitles`

> New here? See the [concepts primer](../README.md).

> The upload fallback (SV-30): process a user-supplied SRT/WebVTT file into the same per-episode payload [`POST /v2/shows/episode-subtitles`](./post-shows-episode-subtitles.md) returns — for episodes OpenSubtitles doesn't have. Nothing is persisted.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::post_parse_subtitles`

## Request

```json
{ "lang": "es", "episodeNumber": 3, "fileName": "ep3.srt", "content": "<raw SRT/VTT text>" }
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `content` | string | **yes** | The file's text, ≤ 2 MB. (The route carries a 4 MiB body limit for the JSON envelope.) |
| `fileName` | string | no | Echoed back as `subtitleFileName`. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Same payload shape as [episode-subtitles](./post-shows-episode-subtitles.md). |
| `400 Bad Request` | Unparseable file, no usable cues, or oversized content. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | No analyzer for `lang`. |

## Behaviour

- Same tolerant parser (savi-core `subtitle::parse_subtitles` — SRT + WebVTT, mixed decimal separators, BOM, tags stripped) and the same processing as the fetch route, so uploaded and fetched episodes are indistinguishable to the simulation.
- A parse failure here is a `400` (the user picked the file); the fetch route maps the same failure to `502` (OpenSubtitles sent it).

## Related

- [`POST /v2/shows/episode-subtitles`](./post-shows-episode-subtitles.md), [`POST /v2/shows/simulate`](./post-shows-simulate.md)
