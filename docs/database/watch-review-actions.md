# watch_review_actions

Migration `0035_watch_review_shelf.sql` adds a nullable `shelf` JSONB column to `watch_review`. Migrations 0036–0040 remove the earlier preview index and build each replacement concurrently after the schema change commits. New captures store their shelf fields at save time. A background worker starts after migration and resumes on cache misses. For older captures the episode browser reads missing fields in batches of 256, folds grades in a consistent account snapshot, and includes the result in the first page. Large backfills persist in the background. Writes check the original row version so a simultaneous grade wins. Inserting an action invalidates that item's projection in the same transaction. Existing captures, actions and schedules remain authoritative.

Migration: `0024_watch_review_actions.sql`.

Append-only sentence-review actions: `seq BIGSERIAL`, account `user_id`, client UUID `id` (text), `item_id`, JSON `payload` containing action and server timestamp. Unique `(user_id,id)` provides retry deduplication. The composite foreign key targets `watch_review(user_id,id)` with account-removal cascade. Index `(user_id,seq)` serves deterministic projection order.

Existing watch_review rows and legacy due/dismissed columns are the immutable baseline. `Store::watch_review_list` overlays action history with `watch_review::fold_actions`; sentence grades do not enter word-review streams. Explicit known, learn and undo-known actions also append shared learning actions with the same ID and timestamp, atomically with the vocabulary projection. PostgreSQL admission/grading is serialized per user via advisory transaction lock; the in-memory implementation uses its single store mutex. Adding an action does not overwrite the captured subtitle or the legacy schedule baseline.

`bookmark` and `candidate` have no review obligation. `admit` creates a due review; `dismiss`/`restore` only change visibility. Explicit grades use the shared FSRS calculation on the sentence's independent memory state. A listening candidate is a new original row derived from explicit learner feedback, with independent ID and no inherited schedule.

The optional `bookmarked` field lives in the original item's JSON payload.
Replaying `save_bookmark` or `remove_bookmark` changes that flag
independently of the schedule. The four [episode grades](../cloud-api/put-watch-review-id.md#bookmarks-and-grades)
reuse the existing action payload and deduplication key. A single action
can both admit and grade the item.

Migration `0046_watch_review_pending_bookmarks.sql` invalidates old
shelf entries for unsaved bookmark placeholders and captures with a
save or removal action. Rebuilt entries include the current bookmark
flag and whether the item is an unsaved bookmark without feedback.
The migration leaves the original capture and action history intact.
