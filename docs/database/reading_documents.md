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


Create is idempotent; content under an existing UUID cannot be overwritten. A progress update rewrites summary and progress atomically only if the expected version matches. Neither operation changes append-only learner evidence. The in-memory store implements the same contract exclusively for synthetic tests.


The immutable document JSON may include episode `source` provenance and
sentence `sourceCue` metadata, or `origin: "device-capture"`. Summaries retain
`source` and `origin` plus a preview of up to 240 Unicode characters from the
current sentence. Progress includes optional `startedAtMs` and `lastReadAtMs`;
updates from older clients preserve these values when omitted. These are JSON
contract additions and require no SQL migration. Clients check the Reading
capabilities before uploading new capture metadata so older servers cannot
silently discard it.
