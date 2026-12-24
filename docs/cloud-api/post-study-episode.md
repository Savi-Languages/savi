# POST /v2/study/episode

Authenticated, read-only analysis for a user-selected synced recording. Reuses
`savi-study` annotation, compound decomposition and synthesis with the cloud's
account-scoped vocabulary buckets. No database migration, AI call, recording,
encounter, learning action or transcript retention occurs. Request bodies must
not be logged. This is library transcript processing, not ambient transcript
sync. When the learner enables word tools (on by default), opening a synced recording analyzes its subtitle text. Turning word tools off prevents this analysis. This transient request is distinct from optional transcript retention, which stays off by default.

Send `{episodeId, lang, lines: [{index, text}]}`. Allow up to 4 MiB
of encoded JSON and 10,000 unique line indexes. Decoded text is limited to
16,000 bytes per line and 500,000 bytes in total. The episode ID can use up
to 1,000 bytes.
Reject duplicate indexes and unsupported languages with 400; require account
authentication (401 without it). The response echoes the supplied episode ID;
it is not a filesystem path or authorization handle.

Response: `{annotated: {lang, lines: [{index, tokens, flagLemmas}]}, synthesis}`.
Token surfaces reproduce the source text exactly. Tokens include optional
reading, lemma, knowledge bucket and raw compound parts. `flagLemmas` uses the
same pre-compound analyzer identities and Known shield as desktop flagging.
Synthesis matches the existing desktop report, including occurrence counts and
source line indexes. Clients create immutable UUID actions only when the user
explicitly flags a line; analysis itself never creates activity.

Native hosts cache successful analysis within the authenticated account for
offline viewing, and invalidate knowledge-dependent snapshots after learning
writes. Live failures are shown with Retry; a missing deployment is not an empty
or successful analysis. No audio is sent to this endpoint.

`reportable` distinguishes vocabulary from grammar-only tokens. `status` shares
Reading and coverage evidence rules (`known`, `studied`, `encountered`,
`new_to_baseline`, `no_evidence`). Non-reportable tokens have null status/bucket;
lookup identity remains available. Malformed optional imported evidence falls
back to open-world labels with a reason-only server warning, never invented mastery.
