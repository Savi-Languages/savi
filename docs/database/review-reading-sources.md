# review_reading_sources

Migration `0035_reading_review_sources.sql`. Primary key `(user_id,document_id)`;
foreign key to Reading documents with cascading deletion. Columns `next_sentence`,
`total_sentences`, `available_at`, and `blocked` track durable preparation progress.
A transactional insert trigger and a one-time backfill register Japanese documents.
The worker checks explicit background-review consent before sending any text.

Each transaction prepares at most 25 sentences and advances the cursor atomically.
Queue capacity failures retain the cursor, report source_blocked and back off for
an hour; explicit Retry can wake blocked sources. Source rows hold no copied text.
