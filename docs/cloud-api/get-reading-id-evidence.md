# GET /v2/reading/{id}/evidence

Returns vocabulary evidence for a page of sentences from the signed-in account's document. Send `Authorization: Bearer <jwt>`. The optional query parameters `offset` (zero-based, default `0`) and `count` (1–50, default `24`) select the page.

The response contains `sentences`, each with its original `index` and ordered `tokens`, plus the account's `baseline` and nullable `ankiObservedAtMs`. Analyzed tokens include `text`, `lemma`, `reading`, `reportable` and `status`. Status is one of `known`, `studied`, `encountered`, `new_to_baseline` or `no_evidence`. Gaps such as punctuation can carry only `text`. An offset beyond the last sentence returns an empty page.

An out-of-range count returns `400`, a missing or invalid token returns `401`, an unknown document returns `404`, and a language without an analyzer returns `501`.
