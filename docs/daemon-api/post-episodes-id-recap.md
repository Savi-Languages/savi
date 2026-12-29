# `POST /v2/episodes/{id}/recap`

> Build (or rebuild) the episode's recap reel — select the most learning-worthy words, plan line×repeat blocks on the condensed timeline, and assemble `<id>.recap.m4a` with ffmpeg.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/recap_routes.rs::post_recap`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | Library id (flat stem or `Show/Ep`); must pass `valid_id`. |

JSON body (all optional):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `limit` | number | no | Max words in the reel. Defaults to 8 (`DEFAULT_RECAP_LIMIT`). Must be ≥ 1. |
| `repeat` | number | no | Times each line repeats in the reel. Defaults to 2 (`recap::DEFAULT_REPEAT`). |

```json
{ "limit": 8, "repeat": 2 }
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Reel built. |
| `400 Bad Request` | `id` invalid; no analyzer for the language; `limit` is 0; no recap-worthy words (word box and `new` both empty); or the ffmpeg build failed. |
| `404 Not Found` | Sidecar missing. |
| `500 Internal Server Error` | Corrupt sidecar, store error, or the recap task panicked. |

```json
{
  "recapPath": "/abs/path/to/Show/Ep.recap.m4a",
  "words": ["容疑", "承認"],
  "durationMs": 42000
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `recapPath` | string | Filesystem path to the written `.recap.m4a`. |
| `words` | string[] | Lemmas included in the reel (order = reel order). |
| `durationMs` | number | Actual assembled duration; falls back to the planned duration when ffmpeg didn't probe. |

## Behaviour

Word selection (`select_recap_words`): word-box entries first, with graduation candidates lifted ahead of the rest (closest to Known = cheapest win), then by in-episode frequency. If the episode's word box is empty, it falls back to the episode's `new` entries so a fresh learner never gets an empty reel. Each word rides its FIRST occurring line.

Computes synthesis + bucket report under one store lock (scoped — the lock is NOT held across the ffmpeg await), then runs `recap::recap_for_episode` off the request thread (`spawn_blocking`). **Side effect:** writes `<library>/<id>.recap.m4a`, replacing any prior reel. Reads events (Level-2 projection) but emits none.

## Related

- [`GET /v2/episodes/{id}/recap/audio`](get-episodes-id-recap-audio.md) — stream the reel this builds.
- [`GET /v2/episodes/{id}/synthesis`](get-episodes-id-synthesis.md) — the word source the reel draws from.
- [`README.md`](README.md) — daemon endpoint index.
