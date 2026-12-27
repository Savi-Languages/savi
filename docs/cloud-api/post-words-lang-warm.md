# `POST /v2/words/{lang}/warm`

> New here? See the [concepts primer](../README.md).

> Folds this user+language's Level-2 projection now, so the next reader doesn't pay for it. `POST /v2/gloss` runs once per subtitle line, and the FIRST one used to absorb the entire cold fold — ~20s against a remote Postgres — which is longer than the extension's 8s fetch budget. The extension calls this once per video bind instead, so the fold happens off the glossing hot path. Deliberately returns no projection data: the caller wants the side effect, not the payload.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::post_words_warm`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` (path) | string | Yes | BCP-47-ish code, e.g. `"ja"`, `"es"`. Reduced to its primary subtag via `base_lang` (`"ja-CC"` → `"ja"`), matching `POST /v2/gloss` — the cache slot this warms. (Not every `/v2/words/{lang}/*` route normalizes the same way today: `/report` and `/buckets` use the raw path value. That's a pre-existing inconsistency, out of scope here — what matters is that warm and gloss agree.) |
| (query params) | — | — | None |
| (body) | — | — | None |

Example: `POST /v2/words/es/warm`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true, "cached": bool, "lemmas": number, "foldedAtMs": number }`. |
| `401 Unauthorized` | Missing/invalid `Authorization: Bearer <jwt>`. Body: `{ "error": "<message>" }`. |
| `500 Internal Server Error` | Store failure. Body: `{ "error": "<message>" }`. |

- `ok` — always `true` on a 2xx response.
- `cached` — whether the projection was **already** warm when this call arrived, probed before the fold runs. `false` on a cold slot (the fold just ran); `true` when a prior call — or any other reader — already folded within the cache TTL. This is the diagnostic that answers "is the cold start actually fixed?" by looking rather than guessing.
- `lemmas` — count of lemmas in the folded projection (`aggs.len()`), a cheap sanity check that the fold found real data rather than an empty log.
- `foldedAtMs` — epoch ms captured at the START of this fold (before the restore-from-disk and delta/full fold ran), not when it finished. The same instant is stamped onto every `deck_cache.put` this call makes, so it is a lower bound on completion time, not the completion time itself.

```json
{
  "ok": true,
  "cached": false,
  "lemmas": 4213,
  "foldedAtMs": 1785903700039
}
```

## Behaviour

Calls the same shared `routes::projections()` fold every other Level-2 read route uses (`/report`, `/buckets`, `/distribution`, review) — this endpoint does not run a second fold path. `cached` is probed via `deck_cache.get` immediately before that call, so it reflects the state on arrival rather than the state after this request's own fold. Idempotent and safe to call repeatedly: a warm slot makes a repeat call a cheap no-op that returns `cached: true` without re-folding. In the `words` namespace rather than under `gloss` because the projection it warms is shared by review, stats and words, not owned by glossing. `POST` rather than `GET` because it performs work (a fold, and a cache write) and must not be treated as cacheable by anything sitting in front of it.

## Related

- [`GET /v2/words/{lang}/buckets`](./get-words-lang-buckets.md) — the read this warms; same shared fold
- [`POST /v2/ai/translate`](./post-ai-translate.md) — the per-word gloss the extension fetches after the projection is warm
- `apps/extension/extension/src/savi/cloud-client.ts::warmProjections` — the extension client seam, fired once per video bind
