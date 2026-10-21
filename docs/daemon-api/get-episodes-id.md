# `GET /v2/episodes/{id}`

> Return one episode's full condensed-timeline sidecar (metadata + spans + lines).

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/lib.rs::get_episode`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | Library id: flat stem (`ep1`) or one-level subpath (`Show/Ep`). Must pass `valid_id` (non-empty, ≤1 `/`, no `.`/`..`, no leading dot, no backslash). |

No query params or body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Sidecar found and parsed. |
| `400 Bad Request` | `id` fails `valid_id` (`{"error":"invalid episode id"}`). |
| `404 Not Found` | No sidecar file for `id`. |
| `500 Internal Server Error` | Sidecar file exists but is corrupt JSON. |

Body is the `Sidecar` struct (camelCase):

| Field | Type | Notes |
| --- | --- | --- |
| `title` | string \| null | Episode title. |
| `source` | string \| null | Source provenance. |
| `lang` | string \| null | Language (raw, not normalized). |
| `show` | string \| null | Show identity stamped at rebuild — travels with the deliverable through upload → restore so a store-less episode still groups with its show. Absent on older sidecars. |
| `showId` | string \| null | The show's stable platform id (see [`GET /v2/episodes`](./get-episodes.md)). Absent on older sidecars. |
| `spans` | array | Kept spans: `{ sourceStartMs, sourceEndMs, condensedStartMs }` — the condensed↔source offset remap. Also drive the [take-import reconstruction](./post-episodes-id-takes-import.md). |
| `lines` | array | Subtitle lines: `{ index, text, startMs, endMs, sourceStartMs }`. `startMs`/`endMs` are the line's padded window in CONDENSED time; `sourceStartMs` is its unpadded start in SOURCE time. |

Optional `englishSubtitles` contains `{version:1, language, provider, sourceId, trackId, sourceOffsetMs, sourceCues, cues}`. Each cue is `{startMs,endMs,text}`. `sourceCues` is the complete accepted primary source timeline; `cues` is the English platform timeline. Subtract the primary `sourceOffsetMs` before temporal alignment. Never pair by array index. Missing/ambiguous matches use clearly labeled contextual machine translation. Old episodes may omit this object.

## Behaviour

Reads and deserializes `<library>/<id>.sidecar.json` via `AppState::load_sidecar` (which also performs the `valid_id` traversal guard). Read-only; no event-store access. This is the raw timing/text map the player loads to highlight lines against the condensed audio.

## Related

- [`GET /v2/episodes`](get-episodes.md) — list episodes.
- [`GET /v2/episodes/{id}/audio`](get-episodes-id-audio.md) — the condensed audio this sidecar maps.
- [`GET /v2/episodes/{id}/annotated`](get-episodes-id-annotated.md) — tokenized + bucket-colored lines.
- [`README.md`](README.md) — daemon endpoint index.
