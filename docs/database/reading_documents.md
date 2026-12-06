# reading_documents

Cloud Postgres stores one imported Reading document per account and UUID. The composite primary key is `(user_id, id)`. Both columns are `TEXT NOT NULL`. The [Reading API](../cloud-api/get-reading.md) scopes queries to the authenticated account. Row-level security is enabled.

| Column | Type | Contents |
|---|---|---|
| `document` | `TEXT` | Immutable document encoded as JSON, including sentences and source data. |
| `summary` | `TEXT` | JSON used by the library list, including progress and version. |
| `progress` | `TEXT` | JSON for resume position, bookmarks, flags and linked audio. |
| `version` | `BIGINT` | Positive revision, initially 1. A progress save must match the current revision. |
| `updated_at_ms` | `BIGINT` | Last write time in Unix milliseconds. |

All columns are required. The `reading_documents_recent` index on `(user_id, updated_at_ms DESC)` supports listing an account's recent documents. The [migration](../../crates/savi-cloud/migrations/0034_reading_documents.sql) also accepts installations where the table already exists.
