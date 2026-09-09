# PUT /v2/watch-review/knowledge

Store a bounded, timestamped snapshot of account-owned Anki study evidence for future paused-hover decisions.

## Auth

Requires the signed-in account JWT as `Authorization: Bearer <jwt>`.

## Request

```json
{
  "lang": "ja",
  "observedAtMs": 1788998400000,
  "entries": [
    {
      "text": "黙秘",
      "method": "explicit expression",
      "intervalDays": 60,
      "suspended": false,
      "reviewed": true
    }
  ]
}
```

At most 10,000 entries and 1.5 MiB of serialized text are accepted. Text fields are bounded and the observation time cannot be in the future. An older snapshot never replaces a newer one.

## Response

```json
{ "saved": true, "entries": 1 }
```

An ignored older snapshot returns `{ "saved": false, "reason": "newer_snapshot_exists" }`.

## Behavior

The snapshot is stored under the authenticated user's private `anki:<lang>` watch-review context. It supplies evidence to AI selection but does not create vocabulary events or mark words known. Whole-card prompts remain phrase or sentence evidence; they do not establish every component word as known. Snapshots older than 30 days remain auditable but cannot assert current mastery.

The desktop normally obtains this payload from the local, read-only [`GET /v2/anki/knowledge`](../daemon-api/get-anki-knowledge.md) route.
