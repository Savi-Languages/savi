# GET /v2/history/sessions

Authenticated, account-scoped raw session history for import reconciliation. No transcript, audio, or vocabulary is returned.

Query: `fromMs` inclusive, `toMs` exclusive, optional `lang`. Windows must be positive and at most 31 days. Returns `{ sessions: EngagementSession[] }`, preserving IDs, sources, stored timezone offsets and original timestamps. A window exceeding 50,000 records returns 400 and must be split; never silently truncates. Missing authentication returns 401. All hosts use the account JWT.

Used by Netflix CSV preview to identify existing imports and potential captured watches. Captured identities must be resolved before matching; time/source presence alone is never treated as an episode match. Unlike topSources, this response is complete for its requested window. This is a reconciliation read, not event pull/sync.
