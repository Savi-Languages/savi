# `POST /v2/words/mark-known`

> New here? See the [concepts primer](../README.md).

> Record a one-tap "I know this" by ingesting a `marked_known` action (a deliberate, lemma-resolved `LearningAction` — see the primer) for the authenticated user.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/ingest.rs::post_mark_known`

## Request

Path params: None. Query params: None.

JSON body (`MarkKnownBody` in `crates/savi-cloud/src/routes/ingest.rs`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | Yes | BCP-47-ish code, e.g. `"ja"`, `"es"`. |
| `lemma` | string | Yes | Dictionary form to mark as known. |

```json
{ "lang": "ja", "lemma": "黙秘" }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Action recorded; body `{ "ok": true }`. |
| `401 Unauthorized` | Missing/invalid `Authorization: Bearer <jwt>`. Body: `{ "error": "<message>" }`. |
| `500 Internal Server Error` | Store failure. Body: `{ "error": "<message>" }`. |

```json
{ "ok": true }
```

## Behaviour

Builds a `LearningAction::marked_known(lang, lemma)` (`crates/savi-core/src/encounter.rs`) for the authenticated user — a fresh action with a new client UUID, `kind: "marked_known"`, and `occurredAtMs` / `createdAtMs` set to now — then ingests it through the SAME `store.ingest` path as [`POST /v2/events`](./post-events.md) (an `EventBatch` with one action and no encounters). So it is append-only, immutable, and idempotent on the action's UUID, and gets the next monotonic server `seq`.

- **The HTTP call is not idempotent.** Unlike [`POST /v2/events`](./post-events.md) (idempotent on a client-supplied UUID), this endpoint mints a *fresh* UUID server-side on every call, so a retry is **not** deduplicated — it records a second `marked_known` action. Harmless in effect (the lemma stays Known either way), but the request itself is not idempotent; the underlying *ingest* still is, just on a UUID this endpoint generates rather than one the caller controls.
- The action is attributed to `AuthUser.0` (the JWT `sub`).
- `marked_known` is known-evidence: in the Level-2 projection it shields the lemma to the **Known** bucket (the "I know this, stop showing it" word state — see the primer), removing it from [`GET /v2/words/{lang}/report`](./get-words-lang-report.md) — unless a *later* flag/mine re-demotes it.
- The web client writes straight to the cloud here; the daemon writes the same action locally and syncs it. The path mirrors the daemon so the shared UI is unchanged.

## Related

- [`GET /v2/words/{lang}/report`](./get-words-lang-report.md) — the report this write removes the lemma from
- [`POST /v2/events`](./post-events.md) — the underlying ingest path (same idempotency / `seq` semantics)
- `../database/learning_actions.md` — the table this action lands in
