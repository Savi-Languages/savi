# `DELETE /v2/episodes/{id}/sync-manifest`

- **Handler:** `crates/savi-daemon/src/http/sync_delete.rs::delete_synced_episode`

Acknowledge an uploaded episode after the client has verified the Drive copy.
The `id` is the library ID. Send a JSON object with the `files` array from
[GET /v2/episodes/{id}/sync-manifest](get-episodes-id-sync-manifest.md) and the
matching `syncVersion`, `captureId`, and `restoreRevision` when present.
The embedded outbox requires a matching `syncVersion`.

The daemon rebuilds the current manifest under the recording lock and checks
the acknowledgement before deleting. An active capture, a pending finish,
a disabled take missing from the upload, unacknowledged alternate subtitles,
or an upload that no longer matches the recording returns `409`.
An invalid or absent episode returns `400` or `404`, respectively.

On success the daemon returns `{ "ok": true, "deleted": [...] }` with the
local paths it removed. The uploaded copy remains in Drive. The legacy
[episode deletion](delete-episodes-id.md) endpoint handles explicit force
deletion separately.
