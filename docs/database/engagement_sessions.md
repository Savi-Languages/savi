# Table: `engagement_sessions`

> New here? See the [concepts primer](../README.md).

> How long the user was actually **engaged**, and how deeply. Each row is one contiguous block of actively-engaged time at a single **activity kind** (`flashcard` / `watch` / `relisten` / `listen` / `ambient`). The other two streams cannot express this: a [`token_encounters`](./token_encounters.md) row is an *instant*, and a stretch of attentive listening that turns up no new vocabulary writes no rows at all. Added by SV-21.

- **Lives in:** both — local SQLite (daemon) and cloud Postgres (savi-cloud)
- **Defined in:** `crates/savi-daemon/src/store/migrations.rs` (SQLite, user_version 6; speech columns added by 8) and `crates/savi-cloud/migrations/0005_engagement_sessions.sql` (Postgres; speech columns added by `0011_engagement_speech.sql`)
- **Daemon outbox:** `crates/savi-daemon/src/store/outbox.rs` writes rows, reads pending records, and marks accepted rows as synced.
- **Status:** active
- **Append-only / mutable:** append-only, immutable. Client-generated UUID `id`; sessions are never revised, only summed — see Semantics.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Client-generated UUIDv4 — the idempotency key. |
| `user_id` | TEXT | no | **Cloud-only.** Owner of the event; not present locally, not part of the wire payload. |
| `seq` | BIGINT | no | **Cloud-only.** `DEFAULT nextval('events_seq')` — the same sequence the other two event tables use, so global ingest order spans all three. |
| `kind` | TEXT | no | The **processing depth** axis: `flashcard` (deliberate retrieval) → `watch` (subtitled video, tab visible *and* focused) → `relisten` (condensed-episode player) → `listen` (video playing while the tab is hidden/unfocused — audio only) → `ambient` (OS tap). Mirrors savi-core's `ActivityKind` (snake_case canon). |
| `lang` | TEXT | no | BCP-47-ish code, e.g. `ja`, `es`. |
| `source` | TEXT | yes | The orthogonal **method** axis: `watch:<episodeId>`, `relisten:<episodeId>`, `flashcard:<sessionId>`, `ambient:<bundleId>`. The same episode legitimately appears under two kinds — watched for a while, then heard from a background tab. |
| `engaged_ms` | INTEGER (SQLite) / BIGINT (PG) | no | **Accrued** engaged milliseconds — *not* the wall span. A block the user half-ignored is worth less than the clock on the wall. Invariant `engaged_ms <= ended_at_ms - started_at_ms` is enforced at both write points. |
| `started_at_ms` | INTEGER / BIGINT | no | Epoch ms (**UTC**) of the first accrual. The attribution anchor — plays the `occurred_at_ms` role the other streams use. |
| `ended_at_ms` | INTEGER / BIGINT | no | Epoch ms (**UTC**) of the last accrual. |
| `tz_offset_min` | INTEGER | no (default `0`) | The device's UTC offset in **minutes east of UTC** at capture time (`-180` in Buenos Aires). See Semantics — this is the one column that cannot be reconstructed later. |
| `speaking_ms` | INTEGER / BIGINT | yes | **SV-30 measured WPM.** Overlap-merged milliseconds of actual *speech* the user was exposed to in this session — subtitle-cue merge for `watch`/`listen`/`relisten`, Whisper/VAD speech time for `ambient`. Distinct from `engaged_ms`, which also credits thinking pauses. NULL on all history and on kinds whose emitter can't measure. |
| `spoken_token_count` | INTEGER / BIGINT | yes | Raw whitespace tokens of that speech (the show-simulation WPM convention — function words count). Both-or-neither with `speaking_ms`, enforced by `sanitize` at both write points; measured WPM = tokens ÷ (`speaking_ms`/60000). |
| `gloss_mode` | TEXT | yes | The gloss **environment** the session ran under: `bare` \| `glossed`. Session-level by design — within a glossed watch, individual tokens still split bare/glossed by the recall threshold; this records the mode, not any token's outcome. NULL where the axis is meaningless (`ambient`, `flashcard`) and on history. Unknown values from newer clients are normalized to NULL, never stored. |
| `created_at_ms` | INTEGER / BIGINT | no | When the row was authored on the client. |
| `sync_status` | TEXT | no | **Local-only.** Outbox state; `DEFAULT 'pending'`, flipped to `'synced'` on cloud ack. |
| `sync_attempts` | INTEGER | no | **Local-only.** `DEFAULT 0`. |
| `synced_at_ms` | INTEGER | yes | **Local-only.** NULL until synced. |

## Indexes

- **Local SQLite**
  - `idx_engagement_sessions_lang (lang, started_at_ms)` — serves the local windowed read (`sessions_between`).
  - `idx_engagement_sessions_outbox (sync_status, created_at_ms)` — serves the outbox drain (`pending` rows oldest-first).
- **Cloud Postgres**
  - `idx_eng_user_seq (user_id, seq)` — global ingest order.
  - `idx_eng_user_started (user_id, started_at_ms)` — serves the stats window read.
  - `idx_eng_user_lang_started (user_id, lang, started_at_ms)` — the same read scoped to one language (what the Stats page always asks for).

## Semantics

- **Time is UTC, always.** Every instant is epoch milliseconds — deliberately `BIGINT`, never `timestamptz`. The server performs **no calendar arithmetic and returns no date strings**: Level 2 folds these rows into fixed 15-minute UTC buckets, and the *client* cuts local days out of those with a real IANA timezone. That is the only layer that can get DST and half-hour zones right; doing it server-side would mean bundling a tzdata copy that goes stale. 15 minutes works as the grain because every UTC offset in use is a whole multiple of it (+05:30, +05:45, +12:45), so any local midnight lands exactly on a bucket edge.
- **Why `tz_offset_min` is stored.** It cannot be backfilled onto append-only history. With it, a client can render *"the local day where I was at the time"*; without it, only *"the local day where I am now"* is expressible — and then moving timezones retroactively re-buckets every past day, silently breaking or inventing a streak.
- **Sessions are chunked, never revised.** Ingest is idempotent on the UUID (`INSERT OR IGNORE` / `ON CONFLICT DO NOTHING`), so a re-send carrying a *larger* `engaged_ms` would be silently dropped and the smallest partial would win. Growing a row in place would also violate hard constraint #3. So the client emits a fresh UUID at most every **5 minutes** and Level 2 sums them. A hard crash therefore loses at most 5 minutes of credit, and the same bound caps the error when a session straddles local midnight.
- **Day attribution.** A session's whole `engaged_ms` is credited to the day containing its `started_at_ms`. The 5-minute cap bounds the midnight-straddle error; proportional splitting isn't worth the complexity.
- **Clamped, never rejected.** `EngagementSession::sanitize` runs at both write points (daemon route and cloud ingest). Rows carry minutes of credit each, so a buggy client could distort every stat — but *refusing* a row would wedge the daemon outbox, which retries until acked. So values are clamped (cap at 5 min and at the wall span, with 5 s of grace for drift between the monotonic accrual clock and the wall stamps; `tz_offset_min` to ±14 h; a `started_at_ms` more than 24 h in the future pulled back to now) and a row left with no positive credit is dropped but still counted as stored so the client acks it.
- **A backward clock step keeps its credit.** If `ended_at_ms < started_at_ms` the wall stamps are incoherent, but `engaged_ms` accrues from a *monotonic* clock and survives exactly that — so the duration is kept and the span rebuilt as `started_at_ms + engaged_ms`.
- **The daemon's ambient pipeline writes `ambient` rows itself** (`crates/savi-daemon/src/ambient/sessionizer.rs::AmbientSessionizer`): runs of VAD speech windows from one app in one detected language, closed by a minute of silence, chunked below the 5-minute clamp. `engaged_ms` covers the speech **and the sub-minute thinking pauses between prompts** — the same rule the flashcard clock applies to a paused card, because Rosetta-style drills are mostly the user thinking. Silence over a minute ends the run uncredited. Only languages in the daemon's `ambient_langs` count — the same policy gate the ambient encounters ride.
- **Ambient never records what another source already has.** Four exclusions, all preventing the same wall-clock minutes being counted twice (`AppState::ambient_should_skip`):
  - **Everything, while Savi itself is making sound.** The webview reports its own audio — the reviewer speaking a card, the re-listen player — via [`POST /v2/ambient/self-audio`](../daemon-api/post-ambient-self-audio.md), and for as long as that hold is live NO process is recorded, whoever it belongs to. This is the platform-independent backstop to the ownership rule below: attribution is per-OS and each OS's lookup can fail, so when we independently know our own sound is out loud, the safe answer doesn't depend on the tap identifying anything. Deliberate cost: a Spanish podcast playing behind a review isn't counted for those seconds — and those minutes already count as `flashcard`.
  - **Savi's own process identity, always** (`dev.leoncao.savi…` on macOS, `savi.exe` on Windows). The reviewer speaks the target word aloud; without this the tap hears it and files an encounter for the word being reviewed, plus an `ambient` session overlapping the `flashcard` one.
  - **Our own webview, by ownership rather than by name.** Savi's webview audio (the reviewer's TTS, the re-listen player) is emitted by a shared helper process — a `com.apple.WebKit.GPU` XPC helper on macOS, an `msedgewebview2.exe` on Windows — not under Savi's own identity. So the own-identity rule never sees it, and the name is useless for telling our webview from anyone else's (a normal desktop runs three or four WKWebView hosts, all reporting that same id; likewise several WebView2 apps). Recording it graded the reviewer's own voice as passive exposure of the very words under review (observed 2026-08-02). Both platforms can answer, by different routes, and `tap::ProcessOwner` resolves it once per process at enumeration:
    - **macOS** — each helper has a **responsible process**, the app that owns it (`kAudioProcessPropertyPID` → `responsibility_get_pid_responsible_for_pid`, compared against the daemon's own responsible pid).
    - **Windows** — a WebView2 host is a *child* of the app embedding it, so the parent-process chain from the session's pid (`CreateToolhelp32Snapshot`) is walked looking for our own pid.

    Only `SelfApp` audio is dropped — another app's webview is recorded normally. Two consequences worth knowing: if the lookup is ever unavailable, **all** webview audio is skipped instead (losing Safari's or Edge's minutes beats corrupting the review data), and a browser Savi itself launched would count as ours — a lost-minutes false negative, never a double-count.
  - **A browser, while the extension is reporting watched lines** (a 90 s grace, refreshed by every `POST /v2/events/watched`). Capture *recording* was already safe — the tap hub switches to `Focused` mode and ambient receives nothing — but watching WITHOUT recording is the common case, since `saviCaptureEnabled` defaults false. There the extension already records the show from subtitles, exactly and with real timings, so transcribing the same audio produced a worse duplicate of both the words and the minutes. Music and drill apps keep being recorded through the same period; the suppression is targeted, not global.
- **Speech stats measure the CONTENT, engaged time measures the USER.** `engaged_ms` credits attention (including bounded thinking pauses); `speaking_ms`/`spoken_token_count` describe the speech that played during it. The split is what makes measured WPM honest: dividing by engaged time would understate fast shows the user paused a lot. Consumers filter by `kind` (+ `gloss_mode`) to exclude "too-ambient" data from averages — the dynamic speech-speed threshold uses `watch` + `relisten` only.
- **`kind` can be re-projected at read time.** `GET /v2/stats/engagement` reports an `ambient` session as `flashcard` when its process identity matches the user's `engagement.deliberateApps` setting (Rosetta Stone and similar) — so the entries are bundle ids on macOS and executable names on Windows. The stored row is never rewritten — changing the setting reinterprets history.
- **Local ↔ cloud differences:** the cloud row adds `user_id` and `seq`; the local row adds the outbox columns. The wire payload (`EngagementSession`) carries neither set.

## Related

- Cloud ingest: [`POST /v2/events`](../cloud-api/post-events.md)
- Daemon write: [`POST /v2/events/session`](../daemon-api/post-events-session.md)
- Cloud Level-2 read: [`GET /v2/stats/engagement`](../cloud-api/get-stats-engagement.md)
- Outbox drain: [`GET /v2/outbox`](../daemon-api/get-outbox.md), [`POST /v2/outbox/ack`](../daemon-api/post-outbox-ack.md)
- Companion streams: [`token_encounters`](./token_encounters.md), [`learning_actions`](./learning_actions.md); ingest order: [`events_seq`](./events_seq.md)

## Netflix CSV provenance

TV source: `import:netflix:{tmdbId}:S{season}E{episode}:{YYYY-MM-DD}:{recordUuid}`. Movie source omits the `S…E…` segment. `recordUuid` is UUIDv5 of schema, authenticated Savi account, stable Netflix profile label, original CSV title, normalized date and duplicate ordinal; chunk IDs derive from recordUuid + chunk index.

One viewing record is an atomic ordinary sessions batch, split into <=5-minute chunks to preserve the existing validator. All chunks share a synthetic 20:00 local anchor and explicit source date; they are estimates, never charted by hour or used as speech evidence. Re-importing preserves the first accepted interpretation. No encounters/actions/reviews accompany an import.
