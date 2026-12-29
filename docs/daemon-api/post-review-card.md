# `POST /v2/review/card`

- **Handler:** `crates/savi-daemon/src/http/anki_routes.rs::post_review_card`

Prepare the local card shown for a word in episode review. This is a daemon
authentication route. Requests that regenerate with teaching instructions
require the pinned owner's JWT.

Send JSON with `episodeId`, `term`, `lineText`, and optional `context`
(up to 20 lines), `enrich`, `instructions`, `promptOnly`, and
`defaultPrompt`. The episode ID identifies the source recording. Oversized requests or a
supplied full `prompt` return `400`. Use teaching instructions to customize
the prompt.

The handler can reuse a saved preparation or an exact Anki card and can
prepare local dictionary content or request enrichment. The response
includes the card HTML and associated media, with prompt information when
available. Preparing a card does not add an Anki note or rate the word.
