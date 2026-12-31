# word_history_clears

[Migration 0047](../../crates/savi-cloud/migrations/0047_word_history.sql)
enables row-level security. The primary key combines `user_id`, `lang`
and trimmed `term` (text, 1–512 bytes for the term). Required bigint
`through_ms` is the inclusive Unix millisecond cutoff. A
[clear](../cloud-api/post-words-lang-history-clear.md) advances it in the
same transaction that removes old line checks. Keep these rows when
rebuilding the form cache so old activity stays cleared.
