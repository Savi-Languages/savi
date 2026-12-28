# GET /v2/reading/{id}

Loads one document by its UUID. Send `Authorization: Bearer <jwt>`. The response contains the immutable `document` (including its sentences), the latest `progress`, a numeric `version`, and `updatedAtMs` in Unix milliseconds.

Use the returned version in the [next progress save](./put-reading-id.md). A missing or invalid token returns `401`. A UUID absent from the signed-in account returns `404`.

When the library advertises `compact-progress-v1`, append `?compact=true` to receive just `progress`, `version` and `updatedAtMs`. Keep the original document in the local cache. Older servers may return the full record.
