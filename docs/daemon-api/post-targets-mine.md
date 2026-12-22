# POST /v2/targets/mine

Collect a target from an acknowledged, actually played subtitle line. The route accepts the daemon's normal bearer authentication: either the configured LAN token or the pinned owner's verified JWT when no LAN token is configured. The caller checks cloud eligibility first and passes only that decision; the daemon never sends a cloud request or receives a separate cloud credential on this route.

Body: `{account, episodeId, tmdb, lineStartMs, occurredAtMs, lang, lineText, surface, lemma, reading?, gloss?, imageBase64?, exportToAnki?, eligible, autoMineToAnki}`. `episodeId` is the platform ID. `lineStartMs` is the actual cue start, not a provider timestamp. `occurredAtMs` must equal the recorded heard encounter. `eligible` is the authenticated cloud `/v2/targets/check` decision for this lemma; `autoMineToAnki` is the current cloud setting read by the client. Text, identity, lemma, reading, gloss and JPEG payload have explicit size limits. Language is normalized. Bad input returns 400; missing matching heard surface/source/time or analyzer mismatch returns 409. Invalid bearer authentication is rejected by the shared daemon auth middleware.

For queued requests from older clients, preserve the original cue and heard
time. Refresh /v2/targets/check for that account, show and language. Verify
the returned account matches, set eligible from exact lemma membership in
the returned list and copy autoMineToAnki. Both endpoints use the lowercase
base language (for example, ES_mx becomes es), with a 16-byte input limit.
If either decision field is missing or null, a new mine returns 409.
An existing mine returns its committed result without exporting. If export
was requested and no note is recorded, ankiPending stays true until the
client retries with a complete decision. Upgrade clients before rollout.
A complete negative decision or disabled export opt-in stops the current
export retry (ankiPending=false). It leaves the artifact and any recorded
note intact. A later export requires a new fully affirmative request.

The daemon requires both an exact existing heard encounter and the analyzer's surface/lemma pair in the line. For a new mine, `eligible:false` returns `{ok:true, skipped:"known-or-suppressed"}` without creating an action. A retry of an already-created mine may finish a pending Anki export even if the current request carries the same cached eligibility decision. Extension callers additionally require 90% actual forward, audible primary-track playback; seeks, pauses and translation tracks do not count.

Durable UUIDv5 identity is `[savi-target-v1, account, lang, episodeId, lineStartMs, lemma]`. Artifact and Mined action are committed atomically to SQLite. Concurrent/replayed requests reuse them; different actual cues may mine the same lemma, per issue #51. The action retains the original heard time so a later known action wins. Its ordinary outbox sync feeds Savi review; no synthetic review grade is added. Existing review context resolves the recorded watch source to its captured line/audio.

Best-effort local artifacts retain the sentence, gloss, optional JPEG frame, and an audio clip matched by exact original cue start plus text. Unavailable/protected media gives a text-only card. Artifact media is used by optional Anki export; it is not a new synced reviewer media format.

Response: `{ok:true, created, noteId, ankiPending, hadAudio, hadImage}` or `{ok:true, skipped:"known-or-suppressed"}`. Anki is written only when request opt-in, `autoMineToAnki`, and `eligible` are all true. Export uses the `savi` deck/model, stable tag and first-field identity, and duplicate prevention. Lost addNote replies are reconciled by tag. Failures retain the completed Savi action and report `ankiPending:true`; retry exports without another action. Automatic exports serialize independently of capture. Each Anki call has a 15-second timeout.

When the daemon has a pinned owner, the request account must match that local owner or the route returns 403. This comparison uses provisioned local trust only, with no account JWT header or outbound cloud call required. LAN-only daemons without provisioned trust still accept LAN-authenticated requests.
