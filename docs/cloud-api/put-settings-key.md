# `PUT /v2/settings/{key}`

> New here? See the [concepts primer](../README.md).

> Last-write-wins upsert of one mutable setting. Always answers with the **winning** row — a client whose write lost the race converges on the stored state without a second round-trip.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/preferences.rs::put_setting`

## Request

Path params:

| Param | Notes |
| --- | --- |
| `key` | Setting name. App-defined, not user text: 1–64 chars of `[A-Za-z0-9._-]`; anything else is `400`. |

JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `value` | any JSON | Yes | The full new value (settings are replaced whole, never merged — keep one setting = one object to avoid torn multi-key writes). ≤ 16 KiB serialized. |
| `updatedAtMs` | integer (i64) | Yes | The writing client's clock; the LWW tiebreaker. |

```json
{ "value": { "enabled": true, "vaultPath": "Learning/Savi", "vaultFolderId": null }, "updatedAtMs": 1751800000000 }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body is the **winning** `SettingRow` (see [`GET /v2/settings`](./get-settings.md)) — the caller's write if accepted, the previously stored row if it was stale. |
| `400 Bad Request` | Invalid key, or value over 16 KiB. Body: `{ "error": "<message>" }`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

## Behaviour

- **LWW accept rule:** the write applies iff `updatedAtMs >=` the stored row's timestamp (ties accept). Rejected writes change nothing — including `version` — and return the stored row, so callers can detect losing by comparing `value`.
- `version` increments server-side on every **accepted** write (first write = 1). It is informational, not a compare-and-swap token.
- Clock skew is tolerated, not solved: `updatedAtMs` is the client's clock. Acceptable for a per-user preference store (see CLAUDE.md: "Mutable bits (settings/profile) are last-write-wins").

## Related

- [`GET /v2/settings`](./get-settings.md) — read side + well-known keys
- [`../database/settings.md`](../database/settings.md) — table doc

## Known keys

Free-form by design, but two are read by the server rather than only stored:

- **`engagement.deliberateApps`** — the deliberate-practice app list.
- **`ai.model.<provider>`** — which model each of the user's own provider keys is spent on (SV-10). Read by `ai::chosen_models` on every AI request, ahead of the `model` column on the `api_keys` row. A model is a choice and a key is a credential; keeping them apart is what lets the model change without re-entering the key.
