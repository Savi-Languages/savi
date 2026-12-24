# review_view_revision

Migration `0034_review_view_revision.sql`. Cloud-only account-scoped scalar
revision (`user_id` primary key, `revision` bigint). Transactional triggers on
watch_review, watch_review_actions, decision context, source manifests and review
vocabulary invalidate the conditional Review response. Screenshot context does
not invalidate the item list. The API combines this scalar with the knowledge
revision. Clients must scope saved revisions by account and backend.
