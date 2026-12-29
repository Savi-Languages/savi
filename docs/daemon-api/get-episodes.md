# `GET /v2/episodes`

> List every deliverable episode in the library with summary metadata (title, language, line/duration counts, take count).

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/library.rs::list_episodes`

## Request

None. No path params, query params, or body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Listing produced (possibly empty). |
| `500 Internal Server Error` | The library directory can't be read. |

Body is `{ "episodes": [EpisodeSummary, ...] }`, sorted ascending by `id`. Each `EpisodeSummary`:

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Library id: a flat stem (`ep1`) for legacy/ingested episodes, or a one-level subpath (`Show/Ep`) for the per-show capture layout. |
| `title` | string \| null | From the sidecar; null when none. |
| `lang` | string \| null | Raw sidecar language (not normalized). |
| `lineCount` | number | Count of subtitle lines in the sidecar. |
| `durationMs` | number | End-ms of the last line (0 if no lines). |
| `takeCount` | number | Captures folded into this episode; `1` for legacy/ingested episodes with no take store, `>1` means the takes dashboard has choices. |
| `captureId` | string \| null | Durable capture identity (`null` for legacy/ingested episodes). Unlike `id` — a recyclable library path, freed when an episode syncs+deletes — this is stable per real-world episode. Clients dedup local vs Drive-synced episodes on it, so a reclaimed path can't hide a distinct synced episode. |
| `show` | string \| null | The show name VERBATIM as captured ("Go! Live Your Way") — the `id`'s folder component is its sanitized shadow. Kept at the **latest-read** name: each capture finish refreshes it on every sibling episode of the same `showId` (display names drift with the streaming profile's UI language). `null` for legacy/ingested episodes; clients fall back to the id folder for display. |
| `showId` | string \| null | The show's STABLE platform id, always `<platform>:<id>` — `netflix:80209013` for a Netflix series, `youtube:UC…` or `youtube:@handle` for a YouTube **channel** (see [`POST /v2/capture/start`](./post-capture-start.md#showid-forms) for the full set and their stability). Clients group the library by this, falling back to the sanitized show folder where absent — captures made before their platform had an id keep `null` and are not backfilled, so an `Unknown Show` group can coexist with a properly grouped one for the same channel. For an episode whose take store is gone (post-sync), both fields fall back to what `rebuild_deliverable` stamped into the sidecar. |
| `createdAtMs` | number \| null | When the deliverable was last written — the **sidecar's mtime** (`null` if unreadable). Added by SV-22 so the library can sort newest-first; before it, `EpisodeSummary` carried no timestamp at all. Deliberately NOT the newest take's `created_at_ms`: takes live in separate per-take files, so reading them would cost an extra file read per take on every listing, and the rebuild time tracks capture recency closely enough to sort by. Clients should sort a missing value LAST, so it can't masquerade as brand new. |

```json
{
  "episodes": [
    { "id": "Show/Ep1", "title": "Episode 1", "lang": "ja", "lineCount": 312, "durationMs": 1380000, "takeCount": 2, "captureId": "netflix_81234", "createdAtMs": 1753189200000 }
  ]
}
```

## Behaviour

Scans the library directory once. Skips dot-dirs (`.capture` in-flight working dirs, `.episodes` take stores) — they hold no deliverable sidecars. Picks up two layouts: flat `<library>/<id>.sidecar.json` (legacy) and per-show `<library>/<show>/<ep>.sidecar.json` (exactly one folder deep). `takeCount` + `captureId` per id are read once via `episode_store::store_index`; `createdAtMs` is one `metadata()` call on the sidecar already being loaded. Ids that fail `valid_id` or whose sidecar is missing/corrupt are silently skipped so one bad file can't break the whole listing. Read-only — no event-store access, no side effects.

## Related

- [`GET /v2/episodes/{id}`](get-episodes-id.md) — full sidecar for one episode.
- [`GET /v2/episodes/{id}/takes`](get-episodes-id-takes.md) — per-episode take dashboard.
- [`README.md`](README.md) — daemon endpoint index.
