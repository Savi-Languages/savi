# POST /v2/words/{lang}/history/clear

Clear the signed-in learner’s timeline for a single trimmed word or
phrase. After confirmation, send the term and the `asOf` timestamp from
[its history](./post-words-lang-history.md).

```json
{ "term": "食べる", "through": 1735689600000 }
```

HTTP 200 returns `{"clearedThrough":1735689600000}`. Reuse the same
`through` on retry. Concurrent clears keep the highest cutoff.
HTTP 400 rejects a missing, nonpositive or future cutoff or invalid term.

The server removes line checks through the cutoff and hides older
encounters and ratings on this timeline. Clients apply the same
[boundary](../database/word_history_clears.md) when they next refresh
the word, including to stale offline activity and dated references.
Saved items, source material and the underlying study log used for scores
remain available. This operation does not delete an account.
