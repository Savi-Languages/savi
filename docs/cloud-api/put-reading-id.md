# PUT /v2/reading/{id}

Saves progress for one document in the signed-in account. Send `Authorization: Bearer <jwt>` and a JSON body using the version from the latest read or save.

```json
{"expectedVersion":1,"progress":{"sentence":0,"audioMs":1250}}
```

Send only the fields the user changed. `sentence` and `bookmarks` use zero-based sentence indices. `audioMs` is the playback position. Other fields are `startedAtMs`, `lastReadAtMs`, `finished`, `archived` and `audioFileId`. Explicit `false`, `0` and `[]` are edits. Send `"audioFileId":null` to unlink audio.

Success returns the [updated record](./get-reading-id.md) with an incremented version. On `409`, read the current record and reapply the intended change to its version. Invalid progress or an empty change returns `400`, a missing or invalid token returns `401`, and an unknown account-owned document returns `404`.

When the library advertises `compact-progress-v1`, append `?compact=true` to receive just `progress`, `version` and `updatedAtMs`. Keep the original document in the local cache. Older servers may return the full record.
