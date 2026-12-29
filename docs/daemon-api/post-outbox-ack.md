# `POST /v2/outbox/ack`

> Mark outbox rows the cloud has accepted as synced, clearing them from the drain. Idempotent.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/outbox_routes.rs::post_outbox_ack`

## Request

The desktop shell sends its current in-memory `X-Savi-Outbox` handle in
addition to the LAN credential. Every session change rotates the handle.
A missing or stale handle returns 403, including during sign-out or startup.
Standalone daemons without a shell expose only their local, unowned rows.

JSON body (camelCase):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `encounterIds` | string[] | no | `token_encounters` ids the cloud accepted. Defaults to `[]`. |
| `actionIds` | string[] | no | `learning_actions` ids the cloud accepted. Defaults to `[]`. |
| `sessionIds` | string[] | no | `engagement_sessions` ids the cloud accepted. Defaults to `[]`. |

```json
{ "encounterIds": ["e1", "e2"], "actionIds": ["a1"], "sessionIds": ["s1"] }
```

> Ack **every** stream the drain counted. Rows a client pushes but never acks stay `queued` forever, and since the desktop drains in a loop until a cycle moves zero rows, an un-acked stream turns that loop into a spin.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Rows marked synced (unknown ids are ignored). |
| `401 Unauthorized` | Missing/wrong daemon token. |
| `500 Internal Server Error` | Store error. |

```json
{ "ok": true }
```

## Behaviour

Sets `sync_status = 'synced'` on the given ids only in the authenticated session’s partition. Idempotent: acking an already-synced or unknown id is a no-op, so a retried ack is safe. The client calls this only AFTER the cloud's [`POST /v2/events`](../cloud-api/post-events.md) returns OK; if the client crashes before acking, the rows stay `queued` and re-push next drain (the cloud dedupes on UUID).

## Related

- [`GET /v2/outbox`](get-outbox.md) — drain pending events.
- [`POST /v2/events`](../cloud-api/post-events.md) — the push that must succeed before acking.
- [`README.md`](README.md) — daemon endpoint index.
