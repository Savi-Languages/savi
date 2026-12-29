# `GET /v2/playback-positions/{episodeKey}`

> New here? See the [concepts primer](../README.md).

> Where the user left one re-listen episode, so any device can resume it. Read when the player opens an episode; the client compares this row with its own local copy and uses whichever is newer (`updatedAtMs`).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/preferences.rs::get_playback_position`

## Request

Path params:

| Param | Notes |
| --- | --- |
| `episodeKey` | SHA-256, as 64 lowercase hex chars, of the episode's **durable identity** — its capture id, or `ingest:<library path>` for a legacy/ingested episode (the key `mergeLibrary` matches a local episode to its Drive copy on). Hashed by the client (`playbackKeyHash`) because the raw identity holds `/` — which Firebase decodes from `%2F` before forwarding, splitting the path — and names the show and episode in request logs. Anything else is `400`. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | A `PlaybackPositionRow` (below), or `null` when nothing is stored for this episode. Deliberately not a 404, so a client can tell "no position" from "route not deployed". |
| `400 Bad Request` | Invalid episode key. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

`PlaybackPositionRow`:

| Field | Type | Notes |
| --- | --- | --- |
| `positionMs` | integer | Playback offset in ms. **`0` means "finished — start fresh"**: a tombstone written when the episode ends, so finishing on one device beats an older mid-episode position from another. |
| `durationMs` | integer \| null | The episode length the writing client saw. A reader ignores a position within ~3 s of (or past) the end — the episode may have been re-condensed shorter since. |
| `updatedAtMs` | integer | The writer's clock (clamped to the server's at write time); the LWW tiebreaker. |

```json
{ "positionMs": 754000, "durationMs": 1620000, "updatedAtMs": 1791600000000 }
```

## Related

- [`PUT /v2/playback-positions/{episodeKey}`](./put-playback-positions-episode-key.md) — write side
- [`../database/playback_positions.md`](../database/playback_positions.md) — table doc
