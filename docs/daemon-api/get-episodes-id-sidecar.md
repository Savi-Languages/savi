# `GET /v2/episodes/{id}/sidecar`

> New here? See the [concepts primer](../README.md).

> The sidecar file's **raw bytes** — byte-for-byte as stored on disk, so its MD5 matches the [sync-manifest](./get-episodes-id-sync-manifest.md). The upload loop uses this (not the parsed [`GET /v2/episodes/{id}`](./get-episodes-id.md), which re-serializes the JSON and would not match) so it can verify the Drive copy byte-exactly and skip already-synced sidecars.

- **Surface:** daemon (savi-daemon)
- **Auth:** LAN token or owner JWT (standard daemon auth)
- **Handler:** `crates/savi-daemon/src/http/library_assets.rs::get_sidecar_raw`

## Request

Path params: `id` — the library-relative episode id, percent-encoded.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The sidecar file bytes, `Content-Type: application/json`. |
| `400 Bad Request` | Invalid id (traversal guard). |
| `404 Not Found` | No sidecar for this id. |

## Related

- [`GET /v2/episodes/{id}`](./get-episodes-id.md) — the parsed sidecar (for the player; re-serialized, not byte-exact)
- [`GET /v2/episodes/{id}/sync-manifest`](./get-episodes-id-sync-manifest.md) — carries this file's md5 + size
