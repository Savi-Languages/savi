# `POST /v2/reading/align`

- **Handler:** `crates/savi-daemon/src/reading_tools/alignment.rs::align`

Start a private alignment job or return the status of an existing job with the
same ID. The endpoint requires a verified owner JWT and the optional
[local Reading runtime](reading-tools.md).

Send JSON with a UUID `id`, `lang` (`ja`, `en`, `es`, `fr`, or `de`),
`model` (`tiny`, `base`, `small`, `medium`, or `turbo`), `sentences`,
and `audioBase64`. The limits are 50,000 sentences, 4 MB of text, and 64 MiB
of decoded audio. Invalid input or a missing local runtime returns `400`.
A different active alignment job returns `429`.

The response is the [owner-scoped job status](get-reading-align-id.md).
Raw audio and other job inputs stay in the local library and are removed
after work finishes or fails. The endpoint creates no learning events.
