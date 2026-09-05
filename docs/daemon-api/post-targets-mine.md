# POST /v2/targets/mine

Collect a target from an acknowledged, actually played subtitle line. Requires the pinned owner's verified JWT; a LAN token alone returns 403. The daemon relays this JWT once to the configured cloud eligibility endpoint and never persists it.

Body: `{account, episodeId, tmdb, lineStartMs, occurredAtMs, lang, lineText, surface, lemma, reading?, gloss?, imageBase64?, exportToAnki?}`. `episodeId` is the platform ID. `lineStartMs` is the actual cue start, not a provider timestamp. `occurredAtMs` must equal the recorded heard encounter. Text, identity, lemma, reading, gloss and JPEG payload have explicit size limits. Language is normalized. Bad input returns 400; missing verified owner/account mismatch 403; missing matching heard surface/source/time or analyzer mismatch 409; failed cloud check 502.

The daemon requires both an exact existing heard encounter and the analyzer's surface/lemma pair in the line, then freshly checks combined cloud knowledge and show suppression. Extension callers additionally require 90% actual forward, audible primary-track playback; seeks, pauses and translation tracks do not count.

Durable UUIDv5 identity is `[savi-target-v1, account, lang, episodeId, lineStartMs, lemma]`. Artifact and Mined action are committed atomically to SQLite. Concurrent/replayed requests reuse them; different actual cues may mine the same lemma, per issue #51. The action retains the original heard time so a later known action wins. Its ordinary outbox sync feeds Savi review; no synthetic review grade is added. Existing review context resolves the recorded watch source to its captured line/audio.

Best-effort local artifacts retain the sentence, gloss, optional JPEG frame, and an audio clip matched by exact original cue start plus text. Unavailable/protected media gives a text-only card. Artifact media is used by optional Anki export; it is not a new synced reviewer media format.

Response: `{ok:true, created, noteId, ankiPending, hadAudio, hadImage}` or `{ok:true, skipped:"known-or-suppressed"}`. Anki is written only when both request opt-in and the current cloud setting are true. Export uses the `savi` deck/model, stable tag and first-field identity, and duplicate prevention. Lost addNote replies are reconciled by tag. Failures retain the completed Savi action and report `ankiPending:true`; retry exports without another action. Automatic exports serialize independently of capture. Each Anki call has a 15-second timeout; cloud eligibility has a 30-second timeout.
