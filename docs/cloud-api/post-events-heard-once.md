# `POST /v2/events/heard-once`

Receipt-required listening upload. Authentication, payload fields, timestamp bounds,
atomic receipt handling and responses match [`POST /v2/events/heard`](post-events-heard.md),
except that a missing/null `eventId` returns 400. No legacy fallback is permitted.

`GET /v2/info` advertises `heardOnceV1: true` when this route is present. Clients
persist the requirement with every queued native listening event and always
upload it here, even after a server rollback. An older server returns 404; retain
the original queued item without blocking unrelated uploads. A capability check
alone is insufficient because a previously queued upload can outlive the server
version that admitted it. The original 30-day expiry still applies.

Deploy through a user-merged PR and repository workflow. No migration or preview
against the shared production database is authorized by local verification.

Delete a queued upload only after a 200 JSON reply whose `eventId` matches the
sent ID, including terminal `expired: true` replies. Missing/mismatched echoes,
non-JSON success pages and errors retain the item. Unsupported routes must back
off while unrelated upload kinds continue. Legacy-route ID clients remain
best-effort across rollback; disable both their producers and queued upload
processing before rolling below receipt-aware handling.
