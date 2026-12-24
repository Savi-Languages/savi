# GET /v2/watch-review/vocabulary

Authenticated and account-scoped. Returns `{revision, entries}` with canonical
Japanese lemmas mapped to `known` or `word_box`. Supplying `?previous=<revision>`
returns only the revision when unchanged. It carries no transcripts, definitions,
Anki snapshots or event history. The backend caches the normalized map separately
from exposure folds, with a 16 MiB aggregate budget and at most 64 accounts.

Clients apply entries to reportable canonical lemmas, never arbitrary substrings
or components of expressions. Local storage is scoped by backend and account;
responses arriving after an account switch or local correction are discarded.
