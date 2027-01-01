# Savi daemon (savi-daemon) HTTP API

Per-endpoint reference for the always-on daemon the Tauri shell embeds. The daemon serves the player SPA, episode/recap media, the dictionary, and the event store (TLS termination is the shell's concern). It owns **Level 1** capture and runs **Level-2** projections through `savi-core` (`vocab::report`/`buckets`, `synthesis::synthesize`).

It binds **loopback only** (`127.0.0.1`; see [Auth & posture](#auth--posture)).

> New here? See the [concepts primer](../README.md) — it defines Level 1/Level 2, surface vs lemma, `TokenEncounter`/`LearningAction`, and the New/WordBox/Known buckets.

## Auth & posture

- **Every API route is behind the auth middleware** (`crates/savi-daemon/src/http/account_auth.rs::auth`), which accepts either of two credentials. There is no unauthenticated mode; a bad/missing credential returns `401`.
  1. **The LAN token** — the shared secret from the daemon's config, as `Authorization: Bearer <token>` **or** `?token=<token>` (the query form exists because the `<audio>` element can't set headers, and is the ONLY place the LAN token is required — a JWT in a URL would leak into logs/history). End state: this token is the shell↔daemon provisioning secret and transition fallback, never shown in any UI.
  2. **The pinned owner's Supabase JWT** (header only) — the same account token the cloud accepts. The desktop webview provisions this via [`POST /v2/auth/trust`](post-auth-trust.md): it fetches the project JWKS (the daemon itself performs no outbound I/O) and pins the signed-in user's `sub` as the owner, re-provisioning on every boot + auth change (which is also how rotated keys arrive). A JWT is accepted only if it verifies against those keys (alg pinned per key, `aud=authenticated`) **and** its `sub` equals the pinned owner; until provisioning, JWT auth fails closed. Verification lives in `crates/savi-daemon/src/auth_jwt.rs`.
- **Identity travels separately: the `X-Savi-Account` header (the credential split).** The two credentials above answer *"may this caller talk to this daemon"*; `X-Savi-Account` answers *"which cloud account owns this request"*, carrying the caller's Supabase access token alongside a LAN-token bearer. It **never grants access by itself** — it only decides what JWT the AI endpoints relay to the cloud proxy. Verification is the same pinned-owner check; the outcome surfaces in AI responses as a typed `unavailable` reason: `noAccount` (no identity sent), `accountMismatch` (a valid session for a *different* account — sign into the same one), `accountUnverified` (present but unverifiable: expired, malformed, or trust not provisioned yet). A rejected header costs AI only; every local endpoint keeps working. This is the extension's request shape — the wrong-account case used to be a total `401` when identity and capability shared one bearer.
- The static player shell (SPA) is served same-origin and is deliberately UNauthenticated — it is just app code; the API and media stay behind the credential.
- **Posture.** The daemon binds **`127.0.0.1` only** — its clients are the desktop webview and the browser extension on the same machine. (Pre-restructure it bound the LAN so a phone could stream re-listen audio directly; phone audio arrives via the cloud instead.) Loopback is NOT a trust boundary — any local process, and via CSRF any website the user visits, can reach these routes — hence the mandatory credential. Header-based identity (extension id / Origin allowlists) is NOT auth — any local process can forge headers — which is why the extension signs in with the account instead. If the daemon's port is taken, the desktop shell walks `preferred..preferred+5` and binds the first free port; clients follow via `get_server_info` (webview) or an authed `/v2/health` probe over the same range (the extension probes with the account JWT). Ambient raw audio never leaves the device; the served `.m4a`s are the user-initiated re-listen library (the scoped exemption — see `CLAUDE.md` hard constraints).

## Ambient exposure (no HTTP surface)

Desktop background listening (SV-18 and SV-79) starts disabled on a new
installation. Settings → Background listening shows the model size, license,
free space and platform requirements. Only an explicit download contacts
Hugging Face. A separate listening choice loads the verified local model.
Stopping listening leaves deliberate recordings alone. Removing the managed
model requires listening to be off and a restart releases the decoder.
Reinstalling requires fresh permission for each account on the computer.

The desktop honors an explicit `whisper_model` path and existing
`<app-data>/models/ggml-small.bin` files. Manage these files outside Soak.
A standalone daemon can still wait for a configured local file.

When listening is enabled, a per-process system-audio tap (`tap::hub::TapHub` — Core Audio process taps on macOS 14.4+, WASAPI process loopback on Windows 10 build 20348+) feeds a VAD gate, speech windows are transcribed **on device** (whisper.cpp behind the `whisper` cargo feature), and the detected-language transcript is tokenized into `TokenEncounter`s with `source: "ambient:<processIdentity>"` — a Spanish song on Spotify becomes `es` exposure, an English podcast `en` exposure. The identity is the OS's own name for the emitting process: a bundle id on macOS (`ambient:com.spotify.client`), an executable filename on Windows (`ambient:spotify.exe`). Which detected languages are kept is the **live** ambient-language scope: seeded from the daemon config (every analyzable language except English) and narrowed at runtime by the desktop webview to the language actually being studied, via [`POST /v2/config/ambient-langs`](post-config-ambient-langs.md). Raw audio exists only in memory and transcript text is dropped after tokenization; nothing ambient is ever stored or synced except the token rows. While a capture session records ([`POST /v2/capture/start`](post-capture-start.md) with `audio: true`), the hub **focuses on the browser family exclusively** (attached synchronously in the start request — no delay) and ambient transcription pauses, resuming at finish. If the local decoder cannot load, the desktop leaves listening off.

## Two-level event model

- `POST /v2/events/heard` writes raw surface **`TokenEncounter`s** (Level 1; lemmatization deferred to Level 2).
- `POST /v2/events/flag` and `POST /v2/words/mark-known` write **`LearningAction`s** (Level 2, lemma-resolved).
- The **word report is read from the cloud**, not the daemon (the cloud is the sole Level-2 engine for words). The daemon's remaining reads (`synthesis`, `annotated`, `recap`) compute Level-2 projections locally from its outbox every call — buckets are never stored. Events are append-only and immutable with client-generated UUIDs.
- **Sync is push-only.** `GET /v2/outbox` hands the client pending events; the client pushes them to the cloud under the user's token and `POST /v2/outbox/ack`s the ids the cloud accepted. The daemon never talks to the cloud and holds no credential.

## Episode IDs

Three id-spaces coexist for one episode, and **a field named `episodeId` means different things by endpoint and direction** — the most common way to call the capture/mine routes wrong. Send the right one:

- **platform id** — what the extension derives from the page, e.g. `netflix:81932329`. Contains a `:` (and other characters a library id can't hold). This is the stable handle for an episode *while it's being watched/captured*.
- **captureId** — `safe(<platform id>)`: the platform id with every non-`[A-Za-z0-9.-_]` character collapsed to a single `_`, e.g. `netflix_81932329`. The path-safe working-dir name used *during* a capture session. Deterministic, so re-starting the same episode resumes it.
- **library id** — `<show>/<episode>` (e.g. `My Show/Captured`), derived from the sanitized show/title at finish. The **durable** id a stitched episode lives under; everything in the library API addresses an episode by this.

Which id each endpoint expects (request) or returns (response):

| Endpoint | id in request | id in response |
| --- | --- | --- |
| `POST /v2/capture/start` | **platform id** (`episodeId`) | **captureId** |
| `GET /v2/capture/state` | — | **captureId** (`captureId`) + **platform id** (`episodeId`), per open session |
| `POST /v2/capture/playback-state` | **captureId** (`captureId`) | — |
| `POST /v2/capture/chunk` | **captureId** (`captureId`) | — |
| `POST /v2/capture/subtitles` | **captureId** (`captureId`) | — |
| `POST /v2/capture/finish` | **captureId** (`captureId`) | **library id** (in a field named `episodeId`) |
| `POST /v2/episode/transcript` | **platform id** (`episodeId`) | — |
| `POST /v2/anki/mine` | **platform id** (`episodeId`) | — |
| `POST /v2/events/heard`, `POST /v2/events/flag` | **library id** (`episodeId`) | — |
| `GET`/`POST`/`DELETE` `/v2/episodes/{id}/...` | **library id** (`{id}` path param) | — |

The trap: **`capture/start` takes the platform id `episodeId` but `capture/finish` returns the library id in a field *also* named `episodeId`** — same field name, different id-space, and you can't pass the latter back to `start`. `anki/mine` and `episode/transcript` take the *platform* id (they `safe()` it internally to find the capture's working data, and `mine` then resolves it to the library id via the capture's `episode.json`); the `events/*` and `episodes/{id}/...` routes take the *library* id, because by then the episode is a durable library entry.

## Errors

Every non-2xx response carries `{ "error": …, "component": …, "code": … }` — the same shape the cloud sends (see [the cloud's note](../cloud-api/README.md#errors) and CLAUDE.md → Errors), so a webview showing a daemon failure and one showing a cloud failure reach the learner identically. `code` is explicit where a handler names one and otherwise derived from the status, so no error is anonymous. `error` is unchanged, so an older webview behaves exactly as it did.

Server errors (5xx) also print one line to the daemon's stderr: `savi: <component>/<code> [<status>] <message>`. That line MAY name an episode — the documented difference between the daemon's own log and the product-analytics pipe.

## Endpoint index

Endpoint registration lives in `crates/savi-daemon/src/http/router.rs::build_router`. The audio fragment route uses the `fragment_router` subrouter in the same file.

| Method | Path | Purpose | Doc |
| --- | --- | --- | --- |
| GET | `/v2/health` | Liveness + credential check. | [get-health.md](get-health.md) |
| GET | `/v2/info` | Build info: global semver + git SHA + built-at. | [get-info.md](get-info.md) |
| POST | `/v2/auth/trust` | Provision account-JWT trust (JWKS + pinned owner). | [post-auth-trust.md](post-auth-trust.md) |
| POST | `/v2/config/ambient-langs` | Scope ambient capture to the language(s) being studied. | [post-config-ambient-langs.md](post-config-ambient-langs.md) |
| GET | `/v2/episodes` | List library episodes with summary metadata. | [get-episodes.md](get-episodes.md) |
| GET | `/v2/library/recent-episodes` | Page through recent local recordings in one language. | [get-library-recent-episodes.md](get-library-recent-episodes.md) |
| GET | `/v2/episodes/{id}` | Full sidecar (metadata + spans + lines) for one episode. | [get-episodes-id.md](get-episodes-id.md) |
| DELETE | `/v2/episodes/{id}` | Audio-sync ack: remove ALL local artifacts after verified upload. | [delete-episodes-id.md](delete-episodes-id.md) |
| POST | `/v2/episodes/{id}/restore` | Write a Drive-synced episode back to local disk (on disconnect). | [post-episodes-id-restore.md](post-episodes-id-restore.md) |
| POST | `/v2/episodes/{id}/lang` | Durably set an episode's language (survives rebuilds). | [post-episodes-id-lang.md](post-episodes-id-lang.md) |
| GET | `/v2/episodes/{id}/audio` | Stream the episode deliverable `.m4a` (full audible capture since 0.36.0; Range-aware). | [get-episodes-id-audio.md](get-episodes-id-audio.md) |
| GET | `/v2/episodes/{id}/subtitles` | Raw subtitle track as captured (SRT/VTT/ASS). | [get-episodes-id-subtitles.md](get-episodes-id-subtitles.md) |
| GET | `/v2/episodes/{id}/sidecar` | Raw sidecar bytes (byte-exact for upload; md5 matches the manifest). | [get-episodes-id-sidecar.md](get-episodes-id-sidecar.md) |
| GET | `/v2/episodes/{id}/sync-manifest` | Per-file sizes + MD5s + capture signals for the Drive upload loop. | [get-episodes-id-sync-manifest.md](get-episodes-id-sync-manifest.md) |
| DELETE | `/v2/episodes/{id}/sync-manifest` | Reclaim local files after acknowledging the exact uploaded manifest. | [delete-episodes-id-sync-manifest.md](delete-episodes-id-sync-manifest.md) |
| GET | `/v2/episodes/{id}/synthesis` | Episode-vs-buckets diff (new / word-box / comprehension). | [get-episodes-id-synthesis.md](get-episodes-id-synthesis.md) |
| GET | `/v2/episodes/{id}/annotated` | Tokenized lines with furigana + per-token bucket coloring. | [get-episodes-id-annotated.md](get-episodes-id-annotated.md) |
| POST | `/v2/episodes/{id}/recap` | Build/rebuild the recap reel `<id>.recap.m4a`. | [post-episodes-id-recap.md](post-episodes-id-recap.md) |
| GET | `/v2/episodes/{id}/recap/audio` | Stream the recap reel `.recap.m4a` (Range-aware). | [get-episodes-id-recap-audio.md](get-episodes-id-recap-audio.md) |
| POST | `/v2/audio/fragment` | Bring audio bytes to the current format — fragmented MP4 with an up-front `sidx` index (the Drive migration's converter). | [post-audio-fragment.md](post-audio-fragment.md) |
| POST | `/v2/ambient/self-audio` | Savi is (or has stopped) making sound — hold ambient off entirely. | [post-ambient-self-audio.md](post-ambient-self-audio.md) |
| POST | `/v2/events/heard` | Record playback exposure as Level-1 `TokenEncounter`s. | [post-events-heard.md](post-events-heard.md) |
| POST | `/v2/events/watched` | Record watch-time exposure (raw line text, no stored episode). | [post-events-watched.md](post-events-watched.md) |
| POST | `/v2/events/session` | Record a block of actively-engaged learning time. | [post-events-session.md](post-events-session.md) |
| POST | `/v2/events/flag` | Flag a line → `flagged` actions for non-Known lemmas. | [post-events-flag.md](post-events-flag.md) |
| POST | `/v2/words/mark-known` | Write a `marked_known` action for a lemma. | [post-words-mark-known.md](post-words-mark-known.md) |
| GET | `/v2/reading/tools` | Report optional local alignment and Anki capabilities. | [get-reading-tools.md](get-reading-tools.md) |
| POST | `/v2/reading/align` | Start or resume a private local audio-alignment job. | [post-reading-align.md](post-reading-align.md) |
| GET | `/v2/reading/align/{id}` | Read an owner-scoped alignment job's status and result. | [get-reading-align-id.md](get-reading-align-id.md) |
| POST | `/v2/reading/anki` | Export a bounded Reading word or sentence card through AnkiConnect. | [post-reading-anki.md](post-reading-anki.md) |
| GET | `/v2/outbox` | Drain pending events for the client to push to the cloud. | [get-outbox.md](get-outbox.md) |
| POST | `/v2/outbox/ack` | Mark outbox rows the cloud accepted as synced. | [post-outbox-ack.md](post-outbox-ack.md) |
| GET | `/v2/dict/{lang}/{term}` | JP→EN dictionary lookup + lean kanji breakdown. | [get-dict-lang-term.md](get-dict-lang-term.md) |
| GET | `/v2/kanji/{lang}/{term}` | Full per-kanji breakdown + example words. | [get-kanji-lang-term.md](get-kanji-lang-term.md) |
| POST | `/v2/tokenize` | Rule-based tokenization of one line (surface + furigana + lemma). | [post-tokenize.md](post-tokenize.md) |
| POST | `/v2/segment` | AI context-aware segmentation of one line (superset of tokenize). | [post-segment.md](post-segment.md) |
| POST | `/v2/explain` | Explain a selected word occurrence in its sentence. | [post-explain.md](post-explain.md) |
| POST | `/v2/ingest` | Manual M1 ingest: condense a subtitle+audio pair into an episode. | [post-ingest.md](post-ingest.md) |
| POST | `/v2/ingest/youtube` | YouTube ingest: fetch timeline-true audio + the real caption track, then condense. | [post-ingest-youtube.md](post-ingest-youtube.md) |
| POST | `/v2/capture/start` | Start (or resume) an extension capture session (+ arm daemon audio, SV-18). | [post-capture-start.md](post-capture-start.md) |
| GET | `/v2/capture/state` | The capture sessions the daemon currently has open (read-only, pollable). | [get-capture-state.md](get-capture-state.md) |
| POST | `/v2/capture/playback-state` | Segment cuts slicing the daemon's own tap recording (SV-18). | [post-capture-playback-state.md](post-capture-playback-state.md) |
| POST | `/v2/capture/chunk` | LEGACY: append an extension-recorded audio chunk (32 MiB body limit). | [post-capture-chunk.md](post-capture-chunk.md) |
| POST | `/v2/capture/subtitles` | Attach the subtitle track to a capture session. | [post-capture-subtitles.md](post-capture-subtitles.md) |
| POST | `/v2/capture/finish` | Finish a capture: stitch + condense into a deliverable episode. | [post-capture-finish.md](post-capture-finish.md) |
| POST | `/v2/episode/transcript` | Store a full subtitle track without a capture (for episode gist). | [post-episode-transcript.md](post-episode-transcript.md) |
| GET | `/v2/episodes/{id}/takes` | List an episode's takes with coverage + enabled state. | [get-episodes-id-takes.md](get-episodes-id-takes.md) |
| POST | `/v2/episodes/{id}/takes/import` | Merge a synced (cloud) deliverable back in as a take — coverage only ever expands. | [post-episodes-id-takes-import.md](post-episodes-id-takes-import.md) |
| POST | `/v2/episodes/{id}/takes/select` | Reorder/enable takes, then rebuild the deliverable. | [post-episodes-id-takes-select.md](post-episodes-id-takes-select.md) |
| DELETE | `/v2/episodes/{id}/takes/{takeId}` | Delete a take, then rebuild the deliverable. | [delete-episodes-id-takes-takeid.md](delete-episodes-id-takes-takeid.md) |
| GET | `/v2/episodes/{id}/takes/{takeId}/audio` | Stream one take's media-time-true audio (Range-aware). | [get-episodes-id-takes-takeid-audio.md](get-episodes-id-takes-takeid-audio.md) |
| GET | `/v2/anki/decks` | List AnkiConnect deck names. | [get-anki-decks.md](get-anki-decks.md) |
| GET | `/v2/anki/knowledge` | Read a compact, language-filtered Anki evidence snapshot. | [get-anki-knowledge.md](get-anki-knowledge.md) |
| POST | `/v2/anki/import` | Seed known-word evidence from an Anki deck. | [post-anki-import.md](post-anki-import.md) |
| POST | `/v2/review/card` | Prepare an episode review card. | [post-review-card.md](post-review-card.md) |
| POST | `/v2/targets/mine` | Collect a heard target with optional idempotent Anki export. | [post-targets-mine.md](post-targets-mine.md) |
| POST | `/v2/anki/mine` | Mine a subtitle line into a new enriched Anki note. | [post-anki-mine.md](post-anki-mine.md) |

See [local reading tools](reading-tools.md) for the shared runtime and storage model.

> Filenames are version-less method-path slugs (no `v1`/`api` token — git history archives old versions). The live paths above stay `/v2/...`.
