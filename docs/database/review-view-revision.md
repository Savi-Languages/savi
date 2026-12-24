# review_view_revision

Migration `0034_review_view_revision.sql`. Cloud-only account-scoped scalar
revision (`user_id` primary key, `revision` bigint). Transactional triggers on
watch_review, watch_review_actions, decision context, source manifests and review
vocabulary invalidate the conditional Review response. Screenshot context does
not invalidate the item list. The API combines this scalar with the knowledge
revision. Clients must scope saved revisions by account and backend.

Migrations 0041–0043 move the two capture indexes out of 0034. The old
expressions rejected a NUL anywhere in a saved JSON string. The new ones
index a reversible projection and leave the original text untouched.
Literal backslashes stay distinct from escaped control characters. A
capture field with a NUL cannot match a plain PostgreSQL job label.

On databases that ran the earlier 0034, 0041 removes the original indexes.
The next two migrations build their replacements concurrently. Allow
extra time for both builds on large libraries. If interrupted, restart
the migrator to rebuild incomplete indexes before enabling the worker.
