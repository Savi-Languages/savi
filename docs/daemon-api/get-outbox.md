# `GET /v2/outbox`

> Drain the daemon's append-only outbox: the pending events the client pushes to the cloud (push-only sync). The daemon never talks to the cloud itself.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/lib.rs::get_outbox`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `limit` | integer | no | Max rows of EACH kind to return (default `500`), oldest first. |

## Response

`200 OK` — an `EventBatch` of events not yet acked, oldest first:

```json
{
  "encounters": [
    { "id": "…", "lang": "ja", "surface": "黙秘", "reading": null, "pos": null, "source": null, "occurredAtMs": 1, "createdAtMs": 1 }
  ],
  "actions": [
    { "id": "…", "kind": "flagged", "lang": "ja", "lemma": "容疑者", "pos": null, "source": null, "intervalDays": null, "occurredAtMs": 2, "createdAtMs": 2 }
  ],
  "sessions": [
    { "id": "…", "kind": "watch", "lang": "es", "source": "watch:netflix:80209013", "engagedMs": 300000, "startedAtMs": 3, "endedAtMs": 300003, "tzOffsetMin": -180, "speakingMs": 210000, "spokenTokenCount": 520, "glossMode": "glossed", "createdAtMs": 300003 }
  ]
}
```

Sessions may additionally carry the SV-30 speech stats (`speakingMs`, `spokenTokenCount`, `glossMode`) — omitted entirely when the emitter didn't measure them; drain them through verbatim.

> **Clients must count every array.** A batch may legitimately carry *only* `sessions` — a stretch of attentive watching produces engaged time even when it turns up no new vocabulary. A drain loop that sizes the batch as `encounters + actions` reads such a batch as empty and never pushes it, so engaged time silently never syncs.

| Status | When |
| --- | --- |
| `200 OK` | Pending batch returned (possibly empty). |
| `401 Unauthorized` | Missing/wrong daemon token. |
| `500 Internal Server Error` | Store error. |

## Behaviour

Reads `EventStore::pending_encounters(limit)` + `pending_actions(limit)` + `pending_sessions(limit)` — rows still `sync_status = 'pending'`. The **client** (the desktop shell) pushes this batch to the cloud's [`POST /v2/events`](../cloud-api/post-events.md) under the user's Supabase token, then calls [`POST /v2/outbox/ack`](post-outbox-ack.md) with the ids the cloud accepted. Push is idempotent on the client UUID, so a crash between push and ack is safe (re-push dedupes server-side). The daemon holds no cloud credential.

## Related

- [`POST /v2/outbox/ack`](post-outbox-ack.md) — clear acked rows from the outbox.
- [`POST /v2/events`](../cloud-api/post-events.md) — where the client pushes the drained batch.
- [`README.md`](README.md) — daemon endpoint index.
