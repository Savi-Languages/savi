# `GET /v2/words/{lang}/proficiency`

> New here? See the [concepts primer](../README.md).

> Per-lemma **proficiency** in `[0, 1]` — the SV-20 reviewer's by-product that drives (and dominates) the extension's **glossing decision** during immersive input, superseding the binary [`/buckets`](./get-words-lang-buckets.md) signal. Proficiency = exposure-weighted mean **retrievability** (current recall probability under the modified-FSRS replay) of the lemma's comprehension sense pairs.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::get_words_proficiency`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` (path) | string | Yes | BCP-47-ish code, e.g. `"es"`, `"ja"`. |

Example: `GET /v2/words/es/proficiency`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "proficiency": { "<lemma>": 0.0–1.0 }, "generatedAt": <ms> }` |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

```json
{
  "proficiency": { "llevar": 0.86, "nube": 0.31 },
  "generatedAt": 1753500000000
}
```

- **Untracked lemmas are absent** — treat absence as `0` (gloss it), exactly like the buckets contract.
- The glossing rule: **gloss when proficiency < threshold**; the threshold is the roaming setting `review.glossThreshold` (default **0.8**), user-adjustable. Rationale for defaulting below FSRS's 0.9 retention convention: under-glossing is cheap (hover is one gesture away and yields a better learning signal) while over-glossing silently destroys retrieval practice.
- Weighting: senses with more recorded encounters dominate the mean, so one rarely-seen weak sense does not force glossing of a word whose dominant sense is solid. If this aggregate ever misbehaves, the planned refinement is context-aware per-pair glossing (see the algorithm doc's Future work).

## Related

- [docs/learning/review-algorithm.md](../learning/review-algorithm.md) — retrievability + aggregation derivation
- [`GET /v2/words/{lang}/buckets`](./get-words-lang-buckets.md) — the binary predecessor; the extension's fallback when this endpoint is unavailable
- `apps/extension/extension/src/savi/cloud-client.ts` — the extension client seam (glossing)
