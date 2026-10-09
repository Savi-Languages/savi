# `GET /v2/playback-positions/{episodeKey}`

> New here? See the [concepts primer](../README.md).

> Where the user left one re-listen episode, so any device can resume it. Read when the player opens an episode; the client compares this row with its own local copy and uses whichever is newer (`updatedAtMs`).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::get_playback_position`

## Request

Path params:

| Param | Notes |
| --- | --- |
| `episodeKey` | The episode's **durable identity**: its capture id, or `ingest:<library path>` for a legacy/ingested episode (the same key `mergeLibrary` matches a local episode to its Drive copy on). Percent-encode it as ONE path segment — ingest keys contain `/` and spaces. 1–512 bytes, no control characters; anything else is `400`. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | A `PlaybackPositionRow` (below). |
| `400 Bad Request` | Invalid episode key. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Nothing stored for this episode — start from the beginning (or from a local position). |
| `500 Internal Server Error` | Store failure. |

`PlaybackPositionRow`:

| Field | Type | Notes |
| --- | --- | --- |
| `positionMs` | integer | Playback offset in ms. **`0` means "finished — start fresh"**: a tombstone written when the episode ends, so finishing on one device beats an older mid-episode position from another. |
| `durationMs` | integer \| null | The episode length the writing client saw. A reader ignores a position within ~3 s of (or past) the end — the episode may have been re-condensed shorter since. |
| `updatedAtMs` | integer | The writer's clock; the LWW tiebreaker. |

```json
{ "positionMs": 754000, "durationMs": 1620000, "updatedAtMs": 1791600000000 }
```

## Related

- [`PUT /v2/playback-positions/{episodeKey}`](./put-playback-positions-episode-key.md) — write side
- [`../database/playback_positions.md`](../database/playback_positions.md) — table doc
