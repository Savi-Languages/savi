# `POST /v2/reading/anki`

- **Handler:** `crates/savi-daemon/src/reading_tools/anki_export.rs::anki`

Export a Reading word or sentence to desktop AnkiConnect. Use a verified
owner JWT. The JSON body contains `episodeId` (the `reading:` source),
`lineText`, `term`, `deck`, `cardType` (`word` or `sentence`), and
optional `reading` and `audioBase64`. Audio must be a WAV clip within
the 8 MB limit. Invalid fields or audio return `400`.

The response contains `noteId`, `hadAudio`, and `alreadyExported`.
The daemon uses an owner-scoped Anki tag to find an existing export before
adding a note. Exporting does not write a Savi exposure or rating. See the
[local Reading tools overview](reading-tools.md) for queue and retry behavior.
