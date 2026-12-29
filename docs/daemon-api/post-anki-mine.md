# `POST /v2/anki/mine`

> Turn the word under the cursor into a new Anki note — enriched with dictionary/kanji data, AI explanation, the line's clipped audio, and a screenshot.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/anki_routes.rs::post_anki_mine`

## Request

Path params: None. Query params: None.

JSON body (`AnkiMineBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `episodeId` | string | Yes | Platform-stable episode id (same value the capture used), so the daemon can locate the episode audio + per-line windows. |
| `lineText` | string | Yes | The subtitle line as shown on screen — used to match the captured line (and its audio window), and as the card front when no capture exists. |
| `surface` | string \| null | No | The inflected surface (token under the cursor) to bold in the sentence; falls back to `term`. |
| `term` | string | Yes | Headword to define (dictionary form when the analyzer supplied one, else the surface). |
| `reading` | string \| null | No | Reading for the headword (drives the furigana line). |
| `imageBase64` | string \| null | No | JPEG screenshot of the current frame (base64, no `data:` prefix); stored as Anki media. |
| `deck` | string \| null | No | Target deck; defaults to `"savi"`. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body with the mine outcome (below). |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Mine task join failure. |
| `502 Bad Gateway` | AnkiConnect unreachable / errored, or `addNote` rejected (e.g. duplicate) — `{ "error": "AnkiConnect: <message>" }`. |

| Field | Type | Notes |
| --- | --- | --- |
| `ok` | boolean | Always `true` on success. |
| `noteId` | integer (i64) | The new Anki note id. |
| `hadAudio` | boolean | Whether a line-audio clip was attached. |
| `hadImage` | boolean | Whether the screenshot was attached. |
| `enriched` | boolean | Whether AI enrichment was attached (`false` = dictionary-only fallback). |

```json
{ "ok": true, "noteId": 1718000000123, "hadAudio": true, "hadImage": true, "enriched": true }
```

## Behaviour

The whole pipeline runs off the request thread (`spawn_blocking`, `mine_line_blocking`). The daemon owns the audio + per-line time map, so it does the full job; the extension just sends the line + term.

1. **Resolve the episode.** `resolve_library_id` translates the platform id (`netflix:<id>`) to the deliverable's `<show>/<ep>` path via the capture's `episode.json`; the sidecar + condensed audio are loaded if they exist (a never-captured episode yields a text-only card).
2. **Match the line** in the sidecar (whitespace-stripped) to get its exact text + a ±6-line scene window for AI context.
3. **Dictionary + kanji** glosses (offline JMdict / KANJIDIC + RTK).
4. **AI enrichment** (`enrichment::enrich`) — optional; asks the **cloud AI proxy** ([`POST /v2/ai/chat`](../cloud-api/post-ai-chat.md), `quality` profile), which runs the provider chain (OpenRouter → Gemini → Groq → Cerebras → OpenAI → Anthropic). Reuses the episode gist (`.episodes/<id>/subtitles.*` → cached `.enrichment` summary) and caches per `(term, sentence, scene, gist)`. The daemon relays the caller's Supabase JWT and holds no AI key (SV-16); caller-not-signed-in / cloud-fail / unparseable → dictionary-only card (`enriched:false`).
5. **Furigana** line (best-effort; uses the JP analyzer, bolding the target surface).
6. **Audio clip** — best-effort: clip the line's window out of the condensed deliverable with ffmpeg; if that has no audio (mined mid-recording), clip straight from the LIVE `.capture` buffer (`clip_line_from_live_capture`). Stored to Anki by absolute path (`storeMediaFile`, same-machine).
7. **Screenshot** — base64 straight to AnkiConnect (no decode).
8. **Write** — `createDeck` (idempotent), `ensureSaviModel` (creates the `savi` note type on first run, otherwise re-syncs its template + CSS), then `addNote` (duplicates rejected → surfaced as `502`).

A missing capture or an ffmpeg failure yields a text-only card, not a failed mine. No event rows are written by this endpoint.

## The `savi` note type

`ensureSaviModel` creates a recognition model named **`savi`** with exactly two fields, **`Front`** and **`Back`** (`inOrderFields: ["Front", "Back"]`); the single card template renders the front as `{{Front}}` and the back as `{{Front}}<hr>{{Back}}`. So the *whole card* is built into these two HTML blobs by `savi_core::card::build_card` — Anki sees no structured fields, just rendered HTML:

- **`Front`** — only the subtitle sentence, with the mined `surface` (falling back to `term`) wrapped in a gold bold span. Nothing else.
- **`Back`** — everything else, stacked in order: the headword (`term`), its `reading`, and the AI **pitch-accent** line; then the **screenshot** (`<img>` → the stored `.jpg`) and clipped **line audio** (`[sound:<file>.m4a]`); the **kanji breakdown** (KANJIDIC readings/meanings + RTK keyword/components/mnemonics + example words); the **meaning** — the rich AI block (core meaning, examples, similar/opposite words, a cultural note) when enrichment is present, else the plain JMdict **glosses**; the **furigana** "読み方" reading line (with the target token highlighted); and the AI **explanation** ("🔍 In Context": sentence translation, word-in-context, scene & subtext).

Every layer is additive — any piece that's missing (no audio, no enrichment, no kanji) simply renders nothing, so a text-only mine still produces a valid two-field card.

## Related

- [`POST /v2/anki/import`](./post-anki-import.md) — the read-side reverse (deck → known-word events)
- [`GET /v2/anki/decks`](./get-anki-decks.md) — list decks
- [`POST /v2/explain`](./post-explain.md) / [`segment`](./post-segment.md) — share the `.enrichment` episode-gist cache
- [`POST /v2/episode/transcript`](./post-episode-transcript.md) — stores the full track the episode gist reads

AnkiConnect HTTP calls have a 15-second per-request timeout. Automatic heard-target collection has its own [idempotent endpoint](./post-targets-mine.md); the manual mine contract is unchanged.
