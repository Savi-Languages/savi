# Savi docs

## Where to start

| I want to… | Start here |
| --- | --- |
| Set up a checkout or run checks | [Workspaces](workspaces.md) · [Development](development/) · [Tools](../scripts/README.md) · [Testing](testing/) |
| Understand the product and data | [Architecture](architecture/) · [Learning](learning/) · [Reading](reading/) |
| Work on an app | [Mobile](mobile/) · [Web](../apps/web/) · [Desktop](../apps/desktop/) · [Extension](../apps/extension/) |
| Check a request or a table | [Cloud](cloud-api/) · [Desktop daemon](daemon-api/) · [Database](database/) |
| Run a service or integration | [Operations](operations/) · [Integrations](integrations/) · [Data sources](data/) |
| Find an old verification result | [Historical reports](history/) |

Use the [ownership table](#the-docs) for individual references. Historical
reports describe specific builds. Check current behavior in the owning module.


[Browser extension](development/browser-extension.md) covers development, tests,
packaging and release coordination for `apps/extension/`.

For historical plans and one-off QA reports, search Git history with
`git log --all -- docs/`. To read a deleted file, use
`git show <deletion-commit>^:<path>`. Check [design decisions](architecture/decisions/)
against the current implementation before relying on them.

Savi is a language-learning tool that turns what you listen to, watch, and read
into learning data — vocabulary tracking, spaced review, and AI-generated
practice. This folder is the reference for its APIs and data; this page gives
you the project layout and the vocabulary the other docs use.

(Product thesis and the bigger design decisions live in [`../CLAUDE.md`](../CLAUDE.md)
and [`immersion-loop-design.md`](learning/immersion-loop-design.md); the reviewer's
scheduling model is specified in [`review-algorithm.md`](learning/review-algorithm.md);
the Savi-owned vocabulary and background Review implementation status is tracked
in [`review-knowledge-roadmap.md`](learning/review-knowledge-roadmap.md);
the show-selector's learning simulation in
[`show-simulation.md`](learning/show-simulation.md); the vendored linguistic datasets
and the attribution they oblige us to show before shipping are in
[`third-party-data.md`](data/third-party-data.md); how the cloud logs and what the
clients report is in [`observability.md`](operations/observability.md); what the Windows
desktop build needs and does differently is in [`windows.md`](development/windows.md).
This page is the orientation;
the per-endpoint and per-table pages are the detail.)

## Project structure

| Path | What it is |
|---|---|
| `crates/savi-core` | Plain Rust library, kept **lean**: the event types, the per-language analyzer, and the **Level-2** projection logic (`vocab`). Both backends link this crate. |
| `crates/savi-study` | Shared dictionary lookup, kanji data, annotation, episode synthesis, card rendering, prompts and enrichment parsing for the daemon and cloud. |
| `crates/savi-daemon` | The **daemon**: a localhost HTTP API on the user's machine. Owns **Level 1** (capture → transcribe → events) and a local **SQLite** outbox the client drains to the cloud. Credential-free — it never talks to the cloud itself. |
| `crates/savi-cloud` | The **cloud**: the all-Rust source-of-truth API, backed by **Postgres** (Supabase). Stores everyone's events, runs the same Level-2 code as the daemon, verifies Supabase JWTs. |
| [apps/desktop](../apps/desktop) | The Tauri desktop shell — embeds the daemon and shows the shared UI in a webview. |
| [apps/mobile](../apps/mobile) | Capacitor iOS/Android hosts for the shared UI and native media, storage, transcription, and capture bridges. |
| [apps/web](../apps/web) | The browser client — the shared UI pointed at the cloud. |
| [packages/ui](../packages/ui) | The **shared UI** (React): Reading, re-listen, review, word lists, and synthesis. One codebase for desktop, web, and mobile. |
| [packages/shared](../packages/shared) | TypeScript mirrors of the Rust event/stats types (kept in sync with the Rust serde output). |
| `docs/` | You are here. See the [map](#the-docs) at the bottom. |

## Concepts

The handful of terms the API and database docs lean on.

### Two levels of processing

Savi processes what you hear/read in two stages:

- **Level 1** — runs *on the device*, in the daemon. Capture audio/subtitles →
  transcribe/segment → emit small, append-only events. Level 1 does **not**
  decide what a word "is"; it only records that a *surface form* was encountered.
- **Level 2** — *derived* state, computed from the Level-1 events. It lemmatizes,
  counts exposures, classifies each word, and builds reports. Level-2 results are
  **never stored as source data** — they're recomputed from the event log on
  demand, so improving an analyzer just re-derives them. The **same Level-2 code
  runs in both the daemon and the cloud**, so they never disagree.

The Level-2 functions the API docs name: `classify` decides a single lemma's
bucket; `report_over` (and its `EventLog` wrapper `report`) builds the words
report; `buckets` is the per-lemma bucket map; `synthesize` builds a per-episode
report (the episode-vs-buckets diff).

### Surface vs lemma

- **Surface form** ("surface") — a word exactly as it appeared: Japanese 話した,
  Spanish *hablé*.
- **Lemma** — its dictionary/base form: 話す, *hablar*. One lemma covers many
  surfaces.

Level 1 stores **surfaces**; turning a surface into a lemma (**lemmatization**)
is a **Level-2** step — so it stays recomputable and is never baked into the
stored events. That is not a technicality: when 0.25.0 fixed Spanish lemma
disambiguation, every user's word list was re-derived correctly on the next
read, with no migration and no rewritten history.

**One surface can have several candidate lemmas.** The vendored Spanish
dictionary maps 5,877 forms to more than one (`mía` → both `mío` and `miar`,
to meow) and offers no ordering. `analyzer::es::disambiguate` picks: a citation
form is its own lemma, digits and function words lose to real trackable words,
and otherwise the most frequent *inflectional family* wins. Genuine syncretism
— `fue` is honestly both `ser` and `ir` — is not resolved, and cannot be
without the sentence; the guarantee is only that the chosen lemma is one of the
readings of what the learner actually heard.

### Reportable token

A **reportable token** is a content word the analyzer keeps. Particles,
punctuation, proper nouns, numerals, and other function words are dropped as
noise. Exposure counts and reports are over **reportable tokens only** — when a
doc says "tokens seen" or a comprehension denominator, it means these.

### The three event streams (the source of truth)

All three are append-only, and every row carries a **client-generated UUID** so
re-sending the same event is a harmless no-op (idempotent). They answer three
different questions — *what did you meet*, *what did you decide*, *how long were
you engaged*:

- **`TokenEncounter`** — one Level-1 raw **surface**-token encounter: *this
  surface was heard/read at this time, from this source*. High-volume; on the
  ambient path these are decontextualized (no readable transcript leaves the
  device).
- **`LearningAction`** — a deliberate or imported, already-**lemma**-resolved
  event: the user **flagged** a word, **mined** it, **marked it known**, or an
  **Anki** card was imported (`anki_seed`).
- **`EngagementSession`** — one contiguous block of actively-engaged time
  (SV-21). Neither stream above can express this: an encounter is an instant,
  and attentive listening that turns up no new vocabulary emits nothing at all.

All three ride the same `EventBatch` on `POST /v2/events`, and every array on it
is optional — the streams version independently.

#### Engaged time

- **Engagement session** — a block of engaged time at a single **activity
  kind**, carrying accrued `engagedMs` (*not* the wall span: a block the user
  half-ignored is worth less than the clock on the wall). Emitted in chunks of
  at most **5 minutes**, because ingest is idempotent on the UUID and a
  re-send carrying a larger total would be silently dropped — so sessions are
  never revised, only summed. Not to be confused with a **capture session**
  below, which is about recording audio.
- **Activity kind** — encodes **processing depth**, shallowest last:
  `flashcard` (deliberate retrieval) → `watch` (subtitled video, tab visible
  and focused — including a paused video the user is actively working on) →
  `relisten` (the condensed-episode player) → `listen` (video playing while the
  tab is hidden or unfocused, so only the audio is reaching them) → `ambient`
  (picked up by the OS tap). The session's `source` string carries the
  orthogonal *method* axis (`watch:<episodeId>`, `relisten:<episodeId>`, …), so
  the same episode can appear as both `watch` and `listen` time.
- **Engaged vs elapsed.** Time accrues while media is playing, or while it is
  paused and the user has interacted within the last minute (hovering a word
  for a gloss is studying). A paused, unfocused window accrues nothing.

#### Time is UTC, always

Every instant in the system is **epoch milliseconds** — absolute and zone-free.
No date string and no `timestamptz` is ever stored or returned. Level 2 folds
engaged time into fixed **15-minute UTC buckets**; the **client** cuts local
days out of those using a real IANA timezone, which is the only layer that can
get DST and half-hour zones right. 15 minutes works because every UTC offset in
use is a whole multiple of it, so any local midnight lands on a bucket edge.

Each session also stores the device's `tzOffsetMin` at capture time, so a client
can render "the local day where I was then" and relocating never retroactively
re-buckets past days. Note that `exposureDays` on the words report predates this
and still counts **UTC** days.

### Word state: buckets

Level 2 sorts each lemma into a **bucket**, computed from the streams above:

- **New** — encountered once, no other evidence.
- **WordBox** ("word box") — seen 2+ times, or explicitly flagged/mined, or a
  *young* Anki card: you're actively learning it.
- **Known** — explicitly marked known, or a *mature* Anki card (interval ≥ 21
  days). Excluded from "what to study" reports.

The rule is **latest explicit evidence wins** — a later flag can demote a Known
lemma back to WordBox.

#### Maturity, graduation, and JSON casing

- **Mature vs still-learning.** An Anki card is **mature** when its review
  interval is ≥ 21 days. Anything less — a *young* card, or a *suspended* one —
  counts as still-learning (WordBox). The only Anki signal we store is the
  interval (`interval_days`), so "young/suspended" just means *not mature*; don't
  expect a separate suspended flag.
- **Graduation.** A WordBox lemma heard on **≥ 5 distinct days** becomes a
  *graduation candidate*: the UI surfaces a one-tap "I know this" that promotes it
  to Known. Nothing graduates automatically — promotion is always an explicit
  action.
- **JSON casing.** The bucket *value* in JSON is **snake_case** (`"new"`,
  `"word_box"`, `"known"`), while the words report *groups* lemmas under
  **camelCase** fields (`new`, `wordBox`). Watch the `word_box` (value) vs
  `wordBox` (field) difference when writing a client.

### Re-listen & capture

The daemon's other half is the re-listen loop — capturing what you watch and
serving it back as condensed, dialogue-only audio. Its nouns:

- **Capture session** — the live stream from the browser extension (or app):
  subtitle text + tab audio pushed to the daemon while you watch. `start` →
  `chunk`/`subtitles` → `finish`.
- **Episode** — a captured or ingested piece of content: its transcript plus
  audio. Addressed by a **library id** (`<show>/<episode>`).
- **Take** — one capture pass of an episode. Multiple takes can be **layered**
  on the same episode; they sit in a **priority order** (index 0 wins) that
  resolves overlapping media-time when the deliverable is rebuilt.
- **Sidecar** — the per-episode `.sidecar.json`: the transcript + timing metadata
  (spans and lines) that the player and Level-2 reads consume.
- **Condensed / "deliverable" audio** — the dialogue-only `.m4a` built from the
  enabled takes (un-captured gaps cut out). The thing you actually re-listen to.
- **Recap reel** — a short audio drill (`<id>.recap.m4a`) of an episode's most
  learning-worthy word-box words, each line repeated a few times.
- **Audio sync / vault** — optional, off by default: when the user connects
  **Google Drive**, the deliverable audio + subtitles + sidecar upload to a
  **vault** folder in *their own* Drive and the local copies are deleted after a
  checksum-verified upload. The cloud only **brokers** the OAuth token (it never
  touches the audio bytes), which keeps captured media off Savi's servers.
  Afterwards the **Drive library** is a third read source (below): any signed-in
  device lists it from a flat Drive query and **streams** each episode from
  Drive. See [immersion-loop-design.md](learning/immersion-loop-design.md) (Open Q7).

Two **capture paths** feed all this:

- **Ambient path** — the OS system-audio tap. Raw audio is transcribed on device
  and **never leaves it**; only decontextualized exposure events are kept.
- **Episode path** — re-listen content the user *deliberately* captured or
  uploaded: the browser extension's subtitle + tab-audio capture, or a manual
  ingest. This is the scoped exemption from "audio never stored" (see
  `CLAUDE.md` hard constraints) — local-first, cloud sync off by default.

### Sync (push-only)

The whole protocol is one endpoint: `POST /v2/events` (push a batch — idempotent
on the client UUID). **There is no pull and no cursor.** The daemon captures
into a local **outbox** and exposes it over localhost (`GET /v2/outbox`); the
**client** drains it and pushes to the cloud under the user's token, then
`POST /v2/outbox/ack`s what the cloud accepted. The daemon never talks to the
cloud and holds no credential. Derived (Level-2) state is **never synced** — the
cloud recomputes it from the events.

### The two backends

- **Daemon** (`savi-daemon`) — a localhost HTTP API, backed by **local SQLite**;
  owns Level 1 plus a local **outbox** (and the re-listen library). It is a
  credential-free local agent.
- **Cloud** (`savi-cloud`) — the **sole source of truth + Level-2 engine**,
  backed by **Postgres** (Supabase); web AND desktop read words from it. Auth is
  a Supabase-issued **JWT** the cloud verifies (JWKS/ES256, HS256 fallback). Also
  brokers Google Drive OAuth for audio sync (holds the refresh token; never the
  audio).
- **The user's Google Drive** — a third read source when audio sync is on: the
  synced re-listen library lives here, and clients stream episodes directly from
  Drive (the cloud brokers only the access token). Audio bytes never pass through
  Savi infrastructure.

### Auth: one account everywhere

Every client signs in with the same **Savi account** (Supabase Auth); the
backends only *verify* the resulting JWT, so the identity provider stays
swappable. The cloud fetches the project's public **JWKS** keys itself and
checks ES256 signatures (`crates/savi-cloud/src/auth.rs`). The daemon verifies
the *same* JWTs but **never fetches anything** — the desktop webview fetches
the JWKS and provisions it over localhost via
[`POST /v2/auth/trust`](daemon-api/post-auth-trust.md), pinning the signed-in
user's `sub` as the machine's **owner**: only that account's JWTs are accepted,
in-memory only, re-provisioned on every boot + auth change (that's also how
key rotation propagates). Loopback is not a trust boundary (any local process,
or via CSRF any website, can reach the daemon), and header-based identity
(extension-id / Origin allowlists) is forgeable by any local process — hence a
real credential on every route.

The daemon's **LAN token** (a shared secret in its config) remains a second,
equal credential: the shell↔daemon provisioning secret, the transition
fallback, and the only token accepted in `?token=` query strings (the `<audio>`
element can't set headers; a JWT in a URL would leak into logs). It is not
shown in any UI. Honest framing: account auth on the daemon is an identity +
UX upgrade (nothing to paste, automatic expiry/rotation, requests that name an
account), not a stronger trust mechanism — a JWT is still a bearer secret over
loopback. Full details: [daemon-api/README.md → Auth & posture](daemon-api/README.md#auth--posture).

The shared UI reads words from the **cloud** on both hosts. The daemon
additionally serves the episode / take / capture / dict / kanji / Anki routes
(the re-listen + capture half) plus the outbox. Both expose `/v2/health`, but
differently: the daemon's requires a credential and returns JSON, while the
cloud's is unauthenticated text.

## The docs

| Owning code | Purpose | References |
| --- | --- | --- |
| [scripts/review-eval](../scripts/review-eval) | Evaluating review quality | [TRIALS](../scripts/review-eval/TRIALS.md) |
| [scripts/workspace.mjs](../scripts/workspace.mjs) | Managing local development workspaces | [workspaces](workspaces.md) |
| [scripts/repair.mjs](../scripts/repair.mjs) | Reproducing and verifying fixes | [repair](development/repair.md) |
| [apps/mobile](../apps/mobile) | Mobile study features and storage | [mobile study](mobile/mobile-study.md) |
| [packages/ui/src/lib/episodeStudy.ts](../packages/ui/src/lib/episodeStudy.ts) | Analysis cache and freshness | [episode analysis cache](architecture/episode-analysis-cache.md) |
| [packages/ui/src/coast](../packages/ui/src/coast) | Shared interaction and layout guidelines | [coast migration](development/coast-migration.md) |
| [packages/ui/src/lib/accountProgress.ts](../packages/ui/src/lib/accountProgress.ts) | Account progress and retry semantics | [account progress](architecture/account-progress.md) |
| [Cloud](../crates/savi-cloud/) | HTTP contract | [Endpoints](cloud-api/README.md) |
| [Daemon](../crates/savi-daemon/) | Local HTTP contract | [Endpoints](daemon-api/README.md) |
| [Storage](../crates/savi-cloud/migrations/) | SQLite and Postgres schema | [Tables](database/README.md) |
| [Cloud](../crates/savi-cloud/) | Account and service boundaries | [Auth](architecture/auth-architecture-decision.md), [Observability](operations/observability.md) |
| [Learning UI](../packages/ui/) | Learning and capture decisions | [Capture](learning/immersion-loop-design.md), [Scope](learning/immersion-learning-scope.md), [Targets](learning/target-words-design.md), [Discovery](architecture/episode-discovery-design.md) |
| [Core](../crates/savi-core/) | Vocabulary and scheduling | [Review](learning/review-algorithm.md), [Licenses](data/third-party-data.md), [Depth weights](architecture/decisions/2026-07-31-depth-weight-training-design.md), [Hover grading](architecture/decisions/2026-08-18-hover-gloss-as-partial-again-design.md) |
| [Cloud](../crates/savi-cloud/) | Speaking and scene practice | [Chat](learning/chat-scenes.md), [Shows](learning/show-simulation.md), [Media design](architecture/decisions/2026-08-29-media-simulation-design.md) |
| [Learning UI](../packages/ui/) | Reading and playback | [Reading parity](reading/ondoku-reading-parity.md), [Visual checks](testing/reading-visual-qa.md) |
| [Cloud](../crates/savi-cloud/) | Reading synchronization and service costs | [Rollout](operations/reading-cloud-rollout.md), [Compatibility](development/live-backend-compat.md), [Egress](operations/egress-controls.md) |
| [Mobile](../apps/mobile/) | Native acceptance and platform differences | [Acceptance](mobile/ACCEPTANCE.md), [Parity](mobile/PARITY.md), [QA](mobile/QA.md), [Sleep timer](mobile/SLEEP-TIMER-QA.md), [Playback history](history/mobile/PR-RECONCILIATION-2026-10-02.md) |
| [Mobile](../apps/mobile/) | Recording and playback | [Capture](mobile/CAPTURE.md), [iOS](mobile/IOS-CAPTURE.md), [Listening time](mobile/LISTENING-ACCOUNTING.md), [Transcription](mobile/LOCAL-TRANSCRIPTION.md), [Rollout](mobile/CLOUD-ROLLOUT.md) |
| [Mobile](../apps/mobile/) | Anki integration | [Evidence](mobile/ANKI-EVIDENCE.md), [Deck export](mobile/ANKI-EXPORT.md) |
| [Learning UI](../packages/ui/) | Reading sources and device checks | [Shows](reading/reading-from-shows.md), [Device results](history/reading/reading-phone-qa-2026-09-22.md), [Validation](testing/reading-validation.md), [Spotify](integrations/spotify-web.md) |
| [Cloud](../crates/savi-cloud/) | Review operations | [Worker](operations/review-worker.md), [Knowledge](learning/review-knowledge-roadmap.md), [Provider pilot](operations/review-provider-pilot.md) |
| [Cloud](../crates/savi-cloud/) | Prior review evidence | [Coverage](history/review/study-coverage-review-2026-10-11.md), [Findings](history/review/review-79-adversarial-review.md), [Acceptance](history/review/review-79-completion.md) |
| [Cloud](../crates/savi-cloud/) | Network and deployment evidence | [Hosting](operations/firebase-egress.md), [Latency](history/egress/egress-latency-2026-10-11.md), [October 10](history/egress/egress-verification-2026-10-10.md), [October 11](history/egress/egress-verification-2026-10-11.md), [Release checks](history/egress/egress-final-readiness-2026-10-11.md) |
| [Browser](../apps/extension/extension/) | Development and packaging | [Build guide](development/browser-extension.md), [Integration](../apps/extension/SAVI.md), [Anki](../apps/extension/plugins/anki/asbplayer-plugin/config.md) |
| [Browser](../apps/extension/extension/) | Design decisions | [Layout](../apps/extension/docs/design/savi-extension-redesign.md), [Language selection](architecture/decisions/2026-08-06-language-gate-design.md) |
| [CI](../.github/workflows/) | Build and release checks | [CI](development/ci-cd.md), [Windows](development/windows.md), [Runbook](testing/manual-verification.md), [Phone QA](testing/mobile-review-qa.md) |

The owning module maintains these references. Keep each endpoint or table
in its section index. READMEs, licenses, skills and repository instructions
belong beside the code or workflow they describe.

Keep temporary plans, fix logs and one-off QA reports in issues or PRs.
At completion, retain decisions and reusable checks in the existing reference.
Script tests inspect tracked paths. The local lint command also checks new,
non-ignored files before staging.

Reviewers verify the scope and relevance of each change. Run `pnpm lint:hygiene`
before sharing changes. It checks repository paths, documented ownership,
relative inline links, generated output, asset budgets and comment patterns.
Files over 1 MiB require an explicit reviewed budget in the checker.

API versioning note: paths are under `/v2/`. We document the **current** version
only; older versions live in git history (a tag/commit per release), so doc
filenames carry no version token.

## Audio format: fragmented MP4 (0.29.0)

Every streamed deliverable — the condensed episode and the recap — is written
as a **fragmented** MP4 (CMAF, ~2 s fragments) by
`savi_daemon::condense::FRAGMENT_ARGS`.

A plain MP4 carries one index for the whole file, so playing three seconds out
of the middle means having the whole file. A fragmented one is a chain of
independently decodable pieces behind a ~729-byte init segment, so a client
fetches the init, the index, and the two fragments it needs — about **67 KB
instead of 3 MB**. It is still an ordinary MP4 that plays in a plain `<audio>`,
so this is not a bet on any one client strategy; MSE, range requests and a
custom protocol handler all get cheaper.

Existing libraries are converted in place by
[`scripts/fragment-library-audio.sh`](../scripts/fragment-library-audio.sh):
a stream copy, verified per file, idempotent, and it leaves the original in
place on any failure.

### The up-front index (0.76.6)

CMAF writes its `moov` before the length is known — duration 0 — and its only
index (`mfra`) sits at the end, where a streaming `<audio>` never looks. So
browsers could not learn an episode's length or seek ahead without reading
every fragment: Android Chrome grew the duration as fragments arrived and
clamped every seek to it (which also defeated resume), and desktop Chrome
waited for the whole file before reporting any metadata.

Every fragmented file now also carries a **grouped `sidx`** between `moov`
and the first `moof` (`savi_daemon::fmp4_index`, applied by
`condense::index_in_place` to every new deliverable). It is standard
ISO/IEC 14496-12, at most 200 references (init + index < 3 KB, so clients up
to 0.76.5 still find the first fragment in their 4 KB head read), and
lossless: every byte kept, the `mfra` offsets shifted to match. Chrome then
knows the full duration from the first few KB and seeks by fetching from the
right fragment.

- **Migration:** local files — the daemon, in the background, once per start
  (`index_migration.rs`); Drive files — the desktop client's audio upgrade pass
  (`apps/desktop/src/fragmentMigration.ts`, via
  [`POST /v2/audio/fragment`](daemon-api/post-audio-fragment.md); done-stamp in
  the `audioIndexMigration` settings row).
- **Unmigrated files still play.** The streaming player (below) works from the
  `mfra`, which every fragmented file has; on the `<audio src>` fallback the
  player takes the episode's length from the library and holds a resume point
  or a seek beyond what the element knows yet until it can reach it.

### The streaming player (0.76.7)

`<audio src>` leaves loading to each browser, and with fragmented MP4 each
engine fails differently: desktop Chrome and WebKit download the whole file
before playing, Android Chrome grows the duration as fragments arrive, and
Firefox reports the full length but can only seek into what it has scanned.
So the re-listen player streams episodes itself, over Media Source Extensions
(`packages/ui/src/lib/streamingAudio.ts`; the standard `MediaSource`, or
Apple's `ManagedMediaSource` on iPhone/iPad), on every platform — web,
desktop (macOS WKWebView, Windows WebView2), phone:

- **Layout first**: the head (init + `sidx` length) and the tail (`mfra`
  fragment index) — the same reads review clips use (`readEpisodeAudioMeta`).
  The full duration is declared to the element before any audio arrives.
- **Fetch from the playhead**: one fragment first (sound within a round trip),
  then chunks that grow with the cushion (64 → 256 KB), up to 2 minutes ahead
  (5 while the page is hidden, for screen-off listening); audio more than 60 s
  behind is evicted. A seek abandons the chunk in flight and fetches at the
  target. Every decision is a pure function of what is actually buffered
  (`streamSchedule.ts`), so seeks and the browser's own evictions are handled
  alike.
- **Every source** through the same range fetcher (`episodeRangeFetcher`): the
  local daemon, Drive via the service worker, Drive from the desktop.
- **Fallback** to `<audio src>` when the browser has no MSE, the file is a
  plain MP4, the stream can't start, or fetches keep failing mid-play (then at
  the same spot, still playing). Recovery (`recoverAudio`, Retry) restarts the
  stream rather than `load()`-ing a MediaSource URL.

**The remux is not bit-identical, and that is expected.** Re-muxing a file that
carries an AAC edit list makes the decoder emit the primed samples it had been
trimming: the output gains exactly one run of digital silence (measured: 1024
samples = 23 ms, amplitude zero) and everything after it shifts by that much.
The script verifies precisely that shape and rejects anything else. Line
timings are therefore up to 23 ms early against migrated audio, which is
inaudible for clip playback but worth knowing before chasing a "drift" bug.

### Clip playback (0.31.0)

Review cards play the **real audio** for their example line — the actual voice,
at natural speed — by fetching only the fragments that cover it.

`clipPlayback.ts` makes three range requests per episode (head → init segment +
timescale + total size; tail → the `mfra` index; then one per clip), and caches
head+tail per episode, so the second clip from an episode costs a single ~64 KB
request. `mp4Index.ts` holds the pure parsing and is tested against real bytes
from a daemon-produced episode rather than synthetic fixtures.

**MSE is why one code path serves both hosts.** With Media Source Extensions,
JS issues every request, so it can carry a daemon token or a Drive bearer — the
thing an `<audio>` element cannot do, and the reason the desktop previously had
to download whole files. A service worker (web-only) or a Tauri custom protocol
handler (desktop-only) would each have solved half the problem.

Verified in the real WKWebView, not a proxy:
`MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"')` is **true** on
`tauri://localhost`. Note that origin reports `isSecureContext: false`, which is
the concrete reason a service worker can never register there — and means any
other secure-context-gated API is unavailable in the desktop webview too.

TTS remains the fallback, never silence: ambient encounters have no episode, a
deleted one has no audio, an un-migrated Drive file has no index, and a runtime
without MSE cannot play fragments. The encounter is recorded either way — which
codepath made the sound is a delivery detail, and `source` records it
(`review:clip` vs `review:tts`) so the two can be weighed differently later.

### Coverage means AUDIBLE, not merely recorded (0.32.0)

A take's `coveredRanges` are derived from segment media times
(`media_start + audio_ms * rate`) — a measure of how much was RECORDED, which
is not the same as how much has sound in it. A tap that captured a muted tab,
or that kept running after losing the browser process, records digital silence
and still claims full coverage.

`condense` therefore subtracts measured silence (`silent_ranges`, ffmpeg
`silencedetect` at -60 dB / 1.5 s) from the claimed coverage before deciding
which subtitle lines to keep. Without it the deliverable promises audio it does
not have: one real episode listed **469 lines of which 229 had nothing but
digital silence behind them**, and half of it decoded to zeros — re-listening
sounded broken because it was, and review clips drawn from those regions played
nothing identifiable.

The threshold is deliberately near digital zero so that only dead air
qualifies; quietly-delivered dialogue must survive. When ffmpeg cannot be asked
the claimed coverage is kept unchanged, because losing real audio is worse than
keeping some silence.

**Existing deliverables are not repaired by this** — they are already written.
Re-capturing or rebuilding an affected episode regenerates it correctly.

### Cloud study and request costs

- [Episode analysis](cloud-api/post-study-episode.md), [tokenization](cloud-api/post-tokenize.md), [dictionary](cloud-api/get-dict-lang-term.md), and [review cards](cloud-api/post-review-card.md).
- [Reading routes](cloud-api/get-reading.md) and [reading_documents](database/reading_documents.md).
- [Live backend compatibility](development/live-backend-compat.md) and the [request and database egress controls](operations/egress-controls.md).
