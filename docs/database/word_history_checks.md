# word_history_checks

[Migration 0047](../../crates/savi-cloud/migrations/0047_word_history.sql)
enables row-level security. The text pair `(user_id, action_id)` is the
primary key and references the accepted review action with cascading
deletion. The row stores `lang`, trimmed `term`, `direction` (reading,
listening or production), `rating` (smallint 1–4) and `at_ms` (bigint).
All columns are required. The index uses account, language, term and time.
[Grading](../cloud-api/put-watch-review-id.md) adds at most one check.
A [timeline clear](../cloud-api/post-words-lang-history-clear.md) removes
old checks. The original schedule and action remain.
