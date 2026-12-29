# `GET /v2/library/recent-episodes`

- **Handler:** `crates/savi-daemon/src/recent_episodes.rs::recent`

List finished local recordings in one language, newest sidecar modification
first. The daemon visits both the flat and per-show layouts across the configured
library roots. Hidden capture and take stores are outside the listing.

Send `lang`, an optional `limit` (default 12, clamped to 1–24), and the opaque
`after` cursor from the previous response. The daemon normalizes the language.
Invalid pagination parameters or a malformed cursor return `400`.

The response contains `episodes` with the same summaries as
[GET /v2/episodes](get-episodes.md), and `next` with the next cursor or
`null`. This endpoint reads the library without writing to it.
