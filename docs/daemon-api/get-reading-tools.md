# `GET /v2/reading/tools`

- **Handler:** `crates/savi-daemon/src/reading_tools.rs::capabilities`

Report the daemon's local Reading capabilities. Use normal daemon
authentication with a verified owner JWT. See [local reading tools](reading-tools.md)
for the credential options and runtime installation.

The response is `{ "alignment": boolean, "anki": true, "maxAudioBytes": 67108864 }`.
Alignment is available when the configured Python executable and local ffmpeg
worker are available. The Anki flag advertises the export route's capability.
This endpoint does not connect to Anki or create a job.
