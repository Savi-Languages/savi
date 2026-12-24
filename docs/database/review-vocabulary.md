# review_vocabulary

Migration 0026. Primary key `(user_id,id)`, indexed text-array forms, and a bounded JSON-serialized TEXT payload with meaning scope, provenance and dictionary point IDs. GIN supports exact form lookup. Explicit review corrections update the projection atomically with immutable watch-review actions. Validated AI may resolve imported meaning evidence to dictionary points; a confirmed review sense cannot cover a different point merely because spelling matches. See review-knowledge-revision.md.
