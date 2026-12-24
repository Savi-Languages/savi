# Table: `playback_positions`

> New here? See the [concepts primer](../README.md).

> Where the user left each re-listen episode, so the phone resumes where the desktop stopped (and vice versa). Mutable and **last-write-wins**, like [`settings`](./settings.md) — a resume point is "where am I", not learning history, so it is deliberately not an event.

- **Lives in:** cloud Postgres (savi-cloud) only. Each client also keeps a local copy in `localStorage` (`savi.pos:<episodeKey>`), written first, so resume works offline and with cloud sync failing.
- **Defined in:** `crates/savi-cloud/migrations/0026_playback_positions.sql`
- **Status:** active (0.76.4)
- **Append-only / mutable:** **mutable**, LWW on `updated_at_ms`.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `user_id` | TEXT | no | Part of the PRIMARY KEY `(user_id, episode_key)`. |
| `episode_key` | TEXT | no | Part of the PRIMARY KEY. SHA-256 (64 lowercase hex chars) of the episode's durable identity — its capture id, or `ingest:<library path>` for a legacy/ingested episode. Hashed by the client, so the cloud never sees a title or path. |
| `position_ms` | BIGINT | no | Playback offset. `0` = finished / start fresh (a tombstone, so a finish beats an older mid-episode position from another device). |
| `duration_ms` | BIGINT | yes | Episode length the writer saw; lets a reader ignore a position at/past the end of a since-re-condensed episode. |
| `updated_at_ms` | BIGINT | no | Writer's clock, clamped server-side to the server's "now" so a future-dated device can't pin the row; the LWW tiebreaker (ties accept). |

## Indexes

The PRIMARY KEY `(user_id, episode_key)` — every access is a point read/write.

## Semantics

- **LWW in one statement:** `INSERT … ON CONFLICT (user_id, episode_key) DO UPDATE … WHERE playback_positions.updated_at_ms <= EXCLUDED.updated_at_ms`, then the winning row is read back and returned.
- **Not an event stream:** no UUID, no `seq`, not part of `POST /v2/events`, nothing Level-2 reads it.
- **Privacy:** a hash and three integers. No text, no audio, no titles — not even in request logs.

## Related

- [`GET /v2/playback-positions/{episodeKey}`](../cloud-api/get-playback-positions-episode-key.md) / [`PUT`](../cloud-api/put-playback-positions-episode-key.md)
