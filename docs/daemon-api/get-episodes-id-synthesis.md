# `GET /v2/episodes/{id}/synthesis`

> Diff one episode's transcript against the user's vocabulary buckets — "which words in this episode don't I know yet?"

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/annotations.rs::get_synthesis`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | Library id (flat stem or `Show/Ep`); must pass `valid_id`. |

No query params or body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Synthesis computed. |
| `400 Bad Request` | `id` invalid, or no analyzer registered for the episode's language. |
| `404 Not Found` | Sidecar for `id` missing. |
| `500 Internal Server Error` | Corrupt sidecar or store error. |

Body is `EpisodeSynthesis` (camelCase):

| Field | Type | Notes |
| --- | --- | --- |
| `episodeId` | string | Echoes the requested id. |
| `lang` | string | Normalized base language of the analyzer. |
| `reportableTokens` | number | Total reportable tokens seen across lines (comprehension denominator). |
| `knownTokens` | number | Of those, already in the `Known` bucket (comprehension numerator). |
| `new` | array | `SynthesisEntry[]` — never-seen or first-encounter lemmas, most-frequent first. |
| `wordBox` | array | `SynthesisEntry[]` — seen-but-not-known lemmas, most-frequent first. |

Each `SynthesisEntry`:

| Field | Type | Notes |
| --- | --- | --- |
| `lemma` | string | Dictionary form. |
| `reading` | string \| null | Analyzer reading from the first occurrence. |
| `pos` | string | Analyzer POS tag. |
| `occurrences` | number | Reportable-token occurrences across the episode. |
| `lineIndexes` | number[] | Subtitle line indexes where the lemma appears (ascending, deduped). |
| `bucket` | `"new"` \| `"word_box"` \| `"known"` \| null | Prior bucket BEFORE this episode is studied; null = never seen. |

## Behaviour

Level-2 read projection. Loads the sidecar, picks the analyzer for the episode's normalized language, then calls `savi_core::synthesis::synthesize` under one store lock. `synthesize` tokenizes each line, lemmatizes the user's prior `TokenEncounter`/`LearningAction` history the same way (`vocab::buckets`), and partitions episode lemmas into `new` / `wordBox`, counting `Known` ones only toward `knownTokens`. Read-only and emits NO events — exposure events come from playback (`POST /v2/events/heard`), and mine/flag/mark-known come from the user acting on this report. Known lemmas are excluded from `new`/`wordBox` by definition.

## Related

- [`GET /v2/words/{lang}/report`](../cloud-api/get-words-lang-report.md) — the global (not per-episode) bucket view.
- [`POST /v2/events/heard`](post-events-heard.md) — records exposures that feed buckets.
- [`POST /v2/episodes/{id}/recap`](post-episodes-id-recap.md) — builds a reel from this synthesis.
- [`README.md`](README.md) — daemon endpoint index.
