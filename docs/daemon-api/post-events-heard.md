# `POST /v2/events/heard`

> Record playback exposure: store every reportable token in a played line as a raw Level-1 `TokenEncounter`.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/learning_events.rs::post_heard`

## Request

JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `episodeId` | string | yes | Library id of the played episode. |
| `lineId` | number | yes | The subtitle line's `index` that was heard. |
| `mediaTimeMs` | number | no | Playback position; accepted but currently unused (logged with the source later). |

```json
{ "episodeId": "Show/Ep1", "lineId": 12, "mediaTimeMs": 84210 }
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Encounters stored. |
| `400 Bad Request` | `episodeId` invalid, or no analyzer registered for the episode's language. |
| `404 Not Found` | Sidecar missing, or `lineId` not present in the episode. |
| `500 Internal Server Error` | Corrupt sidecar or store error. |

```json
{ "lemmas": 5 }
```

| Field | Type | Notes |
| --- | --- | --- |
| `lemmas` | number | Count of `TokenEncounter`s inserted (one per reportable token in the line). The name is historical — the stored rows are surface tokens, not lemmas. |

## Behaviour

**Level 1 (write).** For each reportable token in the line, inserts a `TokenEncounter` carrying the **surface** form (NOT a lemma — lemmatization is deferred to Level 2), plus the analyzer's `reading` and `pos` hints, with `source = "episode:<episodeId>:line:<lineId>"`. Inserts run under one store lock via `EventStore::insert_encounter`.

Complete exposure data is stored deliberately — even tokens whose lemmas are already `Known` — because that is what makes ear-time/comprehension stats possible; the Known shield is applied later by the read-side projections, not here. (Only `POST /v2/events/flag` filters Known at write time.) Events are append-only and immutable with client-generated UUIDs.

## Related

- [`POST /v2/events/flag`](post-events-flag.md) — explicit not-known action (filters Known).
- [`GET /v2/episodes/{id}/synthesis`](get-episodes-id-synthesis.md) — read projection these encounters feed.
- [`GET /v2/words/{lang}/report`](../cloud-api/get-words-lang-report.md) — global bucket view these feed.
- [`../database/`](../database/) — `token_encounters` storage.
- [`README.md`](README.md) — daemon endpoint index.
