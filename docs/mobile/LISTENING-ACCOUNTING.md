# Native listening accounting

Implemented on the reader/playback branch in 0.77.9. This is not a production
release; the branch and its dependencies still require review and user merge.

## Ownership and measurement

Android's `PlaybackService` measures Re-listen playing time, in foreground and
background. `PlayerView` disables its JavaScript engagement clock on this host
so returning to the app cannot count the same time twice. Web, desktop, iOS,
and the separate flashcard clock retain their existing behavior.

`ListeningClock` credits actual advancing media while the previous native
sample was playing. It caps credit by monotonic elapsed time and the media
advance divided by speed. Seek/discontinuity resets the baseline; paused,
buffering, and unexplained sampling gaps over five seconds do not earn time.
Paused-but-present study time is not included in Android Re-listen sessions.
There is no attempt to reconstruct missing historical listening from saved
positions: positions cannot distinguish seeks from listening.

The native event/state distinctions follow the Android
[Media3 player contract](https://developer.android.com/media/media3/exoplayer/listening-to-player-events).

## Crash recovery and sync

- A private `ListeningJournal` stores owner, episode, language, elapsed time,
  timezone offset, and timestamps. No audio, subtitle text, token or credential
  is stored. Android backup is already disabled for the app.
- Closed sessions have immutable UUIDs and at most five minutes of credit.
  Blocks under five seconds are discarded, matching the existing noise floor.
- The open block is checkpointed every five seconds. Only sealed blocks are
  exposed to JavaScript. A process restart seals the last persisted checkpoint
  without extending it across the downtime; the unsaved tail can be lost.
- Native pause, sleep, source replacement and release finalize the block.
  The resumable track retains its language for cold notification playback.
- The bridge requires the selected native owner, then filters every record by
  that owner. Other accounts' records are retained but never returned.
- The client copies records into the existing durable IndexedDB queue before
  acknowledging them. Failed storage/bridge calls retain native records.
  The same UUID reaches `/v2/events`, so replay after a lost acknowledgment is
  idempotent even if the previous queue copy already uploaded.
- The journal is bounded to 4,096 closed sessions across accounts, evicting the
  oldest at capacity. At full five-minute chunks this is about 14 days of
  continuous offline playback; frequent pauses exhaust it sooner.
- Reconciliation runs on foreground/online and every 15 seconds when JavaScript
  can run. Ongoing long blocks are visible after chunk closure, not instantly.
  It mounts only after the existing authentication, consent and account-cache
  gates; importing the module cannot upload activity. Unmount/account changes
  disarm late journal responses.

## Remaining limitations / release gates

- Background **word encounters** have a native producer staged in the isolated
  Android QA package in 0.77.11; regular apps still use JavaScript and can miss
  background words. `HeardClock` measures actual advancing overlap with timed
  subtitles, requiring half a cue before emission at exit/pause. `HeardJournal`
  durably stores immutable event IDs and caches current/successor cues, including
  for cold notification playback. JS suppresses its own word events only after
  per-player native ownership confirmation. Copy-before-ack keeps IDs through
  IndexedDB and the 0.77.10 receipt endpoint. No new cloud contract is added.
  The staged QA producer passed physical Pixel 8 checks on 2026-10-09, including
  locked sleep, background auto-next, and separate-process recovery. Receipt
  deployment and normal-package verification remain release gates. See
  `../database/native_heard_journal.md` and
  `../cloud-api/post-events-heard.md`. Unfinished cue coverage can be lost on
  process death; the journal never guesses exposure from a saved position.
- Native time blocks currently omit speaking-time/token-count fields; measured
  WPM is not available from these Android blocks. Do not infer zero speech.
- iOS background accounting is unchanged and needs its own native producer.
- Regular Pixel and desktop 0.79.0 installations must not be downgraded to this
  subset branch. QA installation does not constitute regular-app delivery.
- Fresh device acceptance and broad regression results are recorded separately
  in `PR-RECONCILIATION-2026-10-02.md`; historical checks are not evidence for
  this change.
