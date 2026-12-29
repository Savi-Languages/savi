# `GET /v2/outbox`

> Drain the daemon's append-only outbox: the pending events the client pushes to the cloud (push-only sync). The daemon never talks to the cloud itself.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/outbox_routes.rs::get_outbox`

## Request

The desktop shell sends its current in-memory `X-Savi-Outbox` handle in
addition to the LAN credential. Every session change rotates the handle.
A missing or stale handle returns 403, including during sign-out or startup.
During startup recovery the daemon can queue verified extension writes once
the desktop supplies its exact sync URL. Verified watch and session requests
wait up to 20 seconds for that URL, then receive 503 if it is still unavailable.
The daemon checks the original account again before accepting a waiting write.
The shell drains those rows after matching sign-in. Standalone daemons expose their local, unowned rows,
including pending rows written by a rollback.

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

The desktop checks the response for `X-Savi-Outbox: scoped-v1` before
uploading anything. The daemon filters by verified account and cloud base
before limiting each stream. Schema 11 leaves legacy and anonymous events
unassigned. The new queue uses `queued` to prevent older global readers
from selecting these events following a downgrade.

The **client** (the desktop shell) pushes this batch to the cloud's [`POST /v2/events`](../cloud-api/post-events.md) under the user's Supabase token, then calls [`POST /v2/outbox/ack`](post-outbox-ack.md) with the ids the cloud accepted. Push is idempotent on the client UUID, so a crash between push and ack is safe (re-push dedupes server-side). The daemon holds no cloud credential.

## Related

- [`POST /v2/outbox/ack`](post-outbox-ack.md) — clear acked rows from the outbox.
- [`POST /v2/events`](../cloud-api/post-events.md) — where the client pushes the drained batch.
- [`README.md`](README.md) — daemon endpoint index.
