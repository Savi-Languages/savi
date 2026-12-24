# POST /v2/tokenize

Tokenizes one review sentence using its language analyzer. Send a bearer token and a JSON object with `lang` and `text`. The maximum text length is 16,000 UTF-8 bytes.

The `tokens` array merges dictionary compounds. `rawTokens` preserves the underlying analysis. Joining the `text` values in either array reconstructs the original sentence, including punctuation and whitespace. Words can include a lemma and a reading.
