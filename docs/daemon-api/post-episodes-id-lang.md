# `POST /v2/episodes/{id}/lang`

> Durably set an episode's language — the tag survives take-rebuilds.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** LAN token or owner JWT, like every daemon route
- **Handler:** `crates/savi-daemon/src/http/library_assets.rs::post_episode_lang`

## Request

`{id}` is the **library id**. JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | yes | Language code; trimmed + lowercased; `[a-z0-9-]`, ≤8 chars. |

```json
{ "lang": "es" }
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | `{ "ok": true, "lang": "es" }` (normalized). |
| `400 Bad Request` | Invalid id or lang. |
| `404 Not Found` | No sidecar for `{id}`. |

## Behaviour

Writes the language to **both** the sidecar (what the list/report reads) and the matching capture's `.episodes/<captureId>/episode.json` (matched on `libraryId` — what a take-rebuild regenerates the sidecar FROM; a sidecar-only edit is silently undone by the next rebuild). Exists because captures from sideloaded subtitles have no known language (`lang: null`): the client auto-tags those with the app's current language mode, before any playback emits heard events.

## Related

- [`get-episodes.md`](get-episodes.md) — where `lang` surfaces.
- [`post-capture-start.md`](post-capture-start.md) — where a known language enters at capture time.
- [`README.md`](README.md) — daemon endpoint index.
