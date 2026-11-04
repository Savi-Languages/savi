# reading_documents

Migration `0026_reading.sql`. Primary key `(user_id,id)`, matching existing cloud owner isolation.

`document` contains immutable bounded JSON text; `summary` contains a denormalized JSON list projection; `progress` contains mutable reading/audio resume, bookmarks, archive/finished state and optional owned Drive audio file ID. `version` is a positive bigint used for atomic optimistic progress updates. `updated_at_ms` orders the indexed per-account library.

Create is idempotent; content under an existing UUID cannot be overwritten. A progress update rewrites summary and progress atomically only if the expected version matches. Neither operation changes append-only learner evidence. The in-memory store implements the same contract exclusively for synthetic tests.


The immutable document JSON may include episode `source` provenance and
sentence `sourceCue` metadata, or `origin: "device-capture"`. Summaries retain
`source` and `origin` plus a preview of up to 240 Unicode characters from the
current sentence. Progress includes optional `startedAtMs` and `lastReadAtMs`;
updates from older clients preserve these values when omitted. These are JSON
contract additions and require no SQL migration. Clients check the Reading
capabilities before uploading new capture metadata so older servers cannot
silently discard it.
