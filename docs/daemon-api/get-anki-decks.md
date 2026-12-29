# `GET /v2/anki/decks`

> List the user's Anki deck names via the local AnkiConnect.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/anki_import.rs::get_anki_decks`

## Request

Path params: None. Query params: None. Body: None.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ decks }`. |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Anki task join failure. |
| `502 Bad Gateway` | AnkiConnect unreachable / errored (`{ "error": "AnkiConnect: <message>" }`) — typically "Anki isn't running". |

| Field | Type | Notes |
| --- | --- | --- |
| `decks` | array of string | Deck names from AnkiConnect's `deckNames`. |

```json
{ "decks": ["Default", "Mining", "Japanese::Vocab"] }
```

## Behaviour

Runs `anki_client::deck_names` off the request thread (`spawn_blocking`), which POSTs the `deckNames` action (AnkiConnect v6) to the configured `anki_url` (default `http://127.0.0.1:8765`). The daemon's failure mode here is "Anki isn't running", mapped to `502`. Read-only — no decks created, no event rows. This is the picker that feeds the deck choice for `/v2/anki/import`.

## Related

- [`POST /v2/anki/import`](./post-anki-import.md) — seed known-word events from a chosen deck
- [`POST /v2/anki/mine`](./post-anki-mine.md) — the reverse: create an Anki note from a line
