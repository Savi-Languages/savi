# word_history_forms

[Migration 0047](../../crates/savi-cloud/migrations/0047_word_history.sql)
enables row-level security. The primary key combines `user_id`, `lang`
and `surface` (text, at most 512 bytes for the form). Nullable text
`lemma` records a single reportable match. Null records a miss.
The [timeline](../cloud-api/post-words-lang-history.md) builds this
cache in batches from existing encounters. Invalidate these derived rows
if the analyzer’s matching rules change. No scores depend on this cache.
