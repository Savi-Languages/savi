# `PUT /v2/playback-positions/{episodeKey}`

> New here? See the [concepts primer](../README.md).

> Last-write-wins upsert of one episode's resume point. Always answers with the **winning** row — a device whose write lost the race (e.g. a phone flushing a stale position after the desktop moved on) converges without a second round trip.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/preferences.rs::put_playback_position`

## Request

Path params: `episodeKey` — as for [`GET`](./get-playback-positions-episode-key.md).

JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `positionMs` | integer (i64) | Yes | ≥ 0. `0` = finished / start fresh. |
| `durationMs` | integer (i64) \| null | No | ≥ 0 when present. |
| `updatedAtMs` | integer (i64) | Yes | ≥ 0. The writing client's clock; the LWW tiebreaker. Stored as `min(updatedAtMs, server now)` — a device whose clock runs ahead can't pin the row (there is no delete). |

```json
{ "positionMs": 754000, "durationMs": 1620000, "updatedAtMs": 1791600000000 }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The **winning** `PlaybackPositionRow` — the caller's write if accepted, the stored row if the write was stale. |
| `400 Bad Request` | Invalid episode key, or a negative position/duration/timestamp. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `422 Unprocessable Entity` | Malformed body (e.g. no `updatedAtMs`). |
| `500 Internal Server Error` | Store failure. |

## Behaviour

- **LWW accept rule:** applies iff `updatedAtMs >=` the stored row's (ties accept), enforced inside one `INSERT … ON CONFLICT … DO UPDATE … WHERE` so two devices racing can't interleave.
- **When the client writes** (`packages/ui/src/lib/playbackPosition.ts`): the position is ALWAYS saved to local storage first; the cloud copy follows on pause, when the page is hidden / frozen / unloaded, when the player closes, and at most every 30 s while playing — only when the position actually changed since the last flush, and never before this episode's cloud read has settled (so a cold-start-slow GET can't be overwritten by the stale local copy it was about to correct). A failed or offline write is dropped — the local copy still resumes this device, and the next write supersedes it.
- Not an event: a resume point is "where am I", not learning history, so it carries no UUID and nothing derives from it (same exception class as [settings](./put-settings-key.md)).

## Related

- [`GET /v2/playback-positions/{episodeKey}`](./get-playback-positions-episode-key.md) — read side
- [`../database/playback_positions.md`](../database/playback_positions.md) — table doc
