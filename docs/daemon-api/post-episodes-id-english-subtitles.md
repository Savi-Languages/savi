# `POST /v2/episodes/{id}/english-subtitles`

Daemon bearer authentication required. The URL-encoded library ID follows the same validation as other episode routes. Body is the `englishSubtitles` object documented in [the sidecar schema](get-episodes-id.md).

Adopts a verified companion into an existing episode store only when it lacks one and the source identity and complete primary cue sequence match. A valid local companion wins. While holding the episode lock, patches only this field into the deliverable sidecar atomically; does not add a take, re-encode audio, or write learning events. Rejects active captures and unavailable stores.

Returns `{ "englishAccepted": true }` only once the deliverable retains valid English. A primary mismatch without an existing valid local companion returns false. Drive sync requires this explicit acknowledgment, refreshes its manifest, and otherwise keeps both copies without overwriting the cloud or reclaiming local files. Errors and older daemons are not successful retention.
