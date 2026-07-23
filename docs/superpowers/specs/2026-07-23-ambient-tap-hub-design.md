# Ambient system capture with browser focus (TapHub + AmbientEngine)

**Date:** 2026-07-23 · **Branch:** `desktop-audio-capture-only-sv-18` (extends savi PR #10) · **Repos:** savi only (extension PR #8 unchanged)

## Goal

The daemon normally captures **all system audio, split by process**, and turns speech into
word-exposure events on device — the product's core ambient promise. While an extension
capture session records the browser, ambient capture **pauses entirely** and the tap
**focuses on the browser family** with **no start delay**.

Example: a Spanish song plays in Spotify → the daemon detects `es`, transcribes locally,
and stores surface-token `TokenEncounter`s (`source: "ambient:com.spotify.client"`). An
English song stores `en` encounters. Nothing else is kept: no episodes, no audio files,
no transcript text.

## Decisions (Leon, 2026-07-23)

- Ambient audio feeds **language detection + local transcription → word exposure**; never stored as episodes.
- Taps are **always-on from daemon start** (TCC prompt fires at first daemon launch).
- **whisper-rs** (in-process whisper.cpp bindings), not a CLI shell-out.
- During a capture session, ambient transcription **pauses entirely** (browser-only focus).
- Lands on the **same SV-18 branch/PR**, version 0.8.0.
- **No new extension signal**: `POST /v2/capture/start` (audio: true) is the focus trigger, and
  focus attaches taps **synchronously in the request path** — the 3 s rescan is drift-repair only.

## Architecture

```
                    ┌────────────── TapHub (one owner of all system taps) ──────────────┐
 process rescan ───▶│ per-process single taps: (bundleId, AudioChunk) streams           │
 (3s drift repair)  │ mode: Ambient  ──────────────▶ AmbientEngine                      │
                    │ mode: Focused{prefixes} ─────▶ HubCaptureSource → AudioEngine     │
                    └────────────────────────────────────────────────────────────────────┘
 AmbientEngine: per-process VAD gate → 16 kHz windows → bounded queue (drop-oldest)
   → 1 serial worker → Transcriber (whisper-rs, lang auto) → analyzer(lang)
   → TokenEncounter{source: "ambient:<bundleId>"} → SQLite outbox → cloud (existing sync)
```

### 1. TapHub — `crates/savi-daemon/src/tap/hub.rs`

The single owner of Core Audio taps; consumers never build taps themselves.

- Maintains **one single-process tap per audio-emitting process** (reuses
  `new_process_tap_description(&[id])` + `build_running`; a one-process mixdown IS a split).
  Emits chunks tagged with the process bundle id.
- **Modes.** `Ambient` (default from daemon start): tap every emitting process; chunks →
  AmbientEngine. `Focused { prefixes }`: tear down non-matching taps, run only the browser
  family; chunks → the capture engine via `HubCaptureSource`.
- **Immediate focus.** `focus(prefixes)` runs enumerate+attach synchronously before
  returning; it is called inside `post_capture_start` (audio: true) and the
  `playback-state` watchdog re-arm, so the tap is live when the HTTP response leaves.
  The periodic 3 s rescan only repairs drift afterwards (audio-helper birth on first
  sound, helper respawn, new/gone emitters in Ambient mode). A browser that has never
  emitted audio has no process object to tap; the rescan attaches within ~3 s of first
  sound — segments are media-time-keyed, so a late attach measures short and stitches
  correctly, never misaligned.
- `unfocus()` (capture finish / engine stop) returns to Ambient and resumes taps.
- **Seams.** The hub takes an injected tap-spawner (`Fn(&[AudioObjectID]) -> Box<dyn CaptureSource>`)
  and process-enumerator, so hub logic tests run with fakes on any OS. `HubCaptureSource`
  implements the existing `CaptureSource` trait — **AudioEngine, wav writer, seq logic,
  and their tests are untouched**. Non-macOS: hub inert (ambient off, capture reports
  `unavailable`, unchanged).
- `ProcessTapSource` (the session-scoped browser tap from earlier in this branch) is
  absorbed: its discovery/rescan guts move into the hub; the standalone type is removed.

### 2. AmbientEngine — `crates/savi-daemon/src/ambient.rs`

- **VAD gate per process stream** (pure, unit-tested): RMS energy gate with hangover.
  Accumulates speech; cuts a window at ≥ 25 s or at a ≥ 1.2 s silence gap; windows
  < 2 s of speech are dropped; pure silence never leaves the gate.
- **Resample** 48 → 16 kHz in memory (mono already; small FIR/decimate — pure, tested).
- **Bounded queue** (cap 3 windows, drop-oldest with a log) → **one serial worker
  thread** → Transcriber. CPU stays bounded regardless of how many apps play.
- **Exposure write**: detected lang → `normalize_lang` → analyzer (`en`/`es`/`ja`) →
  `reportable_lemmas(text)` → `TokenEncounter{ lang, surface, reading, pos,
  source: "ambient:<bundleId>", occurred_at_ms: window start }` → `store.insert_encounter`.
  Detected languages without an analyzer are dropped (debug log).
- **Privacy by construction**: audio exists only in in-memory buffers (whisper-rs takes
  samples in memory — no temp files); transcript text is dropped after tokenization;
  only Level-1 token encounters persist/sync — same rows as `watched`/`heard`.
- Paused/resumed by hub mode; partial VAD windows are discarded on pause (never carried
  across a focus).

### 3. Transcriber — `crates/savi-daemon/src/transcribe.rs`

- `trait Transcriber { fn transcribe(&self, samples_16k_mono: &[f32]) -> Result<Transcription> }`
  with `Transcription { lang: String, text: String }`.
- `WhisperTranscriber` behind a new **`whisper` cargo feature** (mirrors the `ja` feature
  pattern): whisper-rs with auto language detection; Metal on macOS. The **desktop shell
  enables the feature**; the fast `cargo test -p savi-daemon` loop builds without the
  C++ toolchain and uses `FakeTranscriber`.
- **Model**: GGML file path from daemon config (`whisper_model` in `daemon.json` /
  `ServerConfig`); when unset, the daemon falls back to
  `<app-data>/models/ggml-small.bin` if that file exists. Ambient pipeline is
  cleanly disabled (single log line) when the feature is off, the model is missing, or
  taps are unavailable. No auto-download in v1 (builders fetch the model once).

### 4. savi-core: `en` analyzer

Space-delimited segmentation identical to `es`, with an English stopword list;
registered for `"en"`. Required so English audio stores English exposure.

## Stitching equivalence (unchanged, for the record)

The extension's `Segmenter` still cuts segment-start/segment-end on pause/seek/rate and
ships them via `playback-state`; daemon-side, samples outside open segments are dropped
(pause/seek gaps never enter the audio) and finish runs the same first-listen-wins
`plan_stitch` + `atempo(1/rate)` as the MediaRecorder era. Boundary slack is now
op-transport latency (tens of ms, comparable to MediaRecorder's own start latency);
spans are computed from measured audio length, so worst case is a tiny overlap resolved
by first-listen-wins or trailing near-silence at a pause.

## Error handling

- Tap creation failure in Ambient mode: log, skip that process, retry next rescan.
- Focus attach failure at capture/start: reported as `audio: unavailable` (existing contract).
- Whisper failure on a window: log, drop window, worker continues.
- Store insert failure: log, drop window's events (same posture as other Level-1 writers).
- Daemon shutdown: hub drops all taps; in-flight window lost (acceptable).

## Testing

- Hub: mode switching, synchronous focus attach, drift-rescan add/remove, routing —
  injected fake spawner/enumerator, any OS.
- VAD gate + resampler: pure unit tests (synthetic tones/silence patterns).
- Ambient end-to-end: fake chunk feed + `FakeTranscriber` → correct `es`/`en` encounters
  with `ambient:` sources in the store; no-analyzer language dropped.
- Focus: engine start pauses ambient (no ambient encounters during focus), resume after;
  partial windows discarded.
- `en` analyzer unit tests (savi-core).
- `#[ignore]` live test: real whisper on generated audio (manual).
- Manual E2E: Spanish song in Spotify → `ambient:com.spotify.client` `es` rows;
  start a capture → Spotify rows stop; finish → they resume. TCC prompt at first
  daemon launch.

## Out of scope (explicit)

- Ambient transcription of the browser *while a capture session runs* (paused by decision).
- Per-app ear-time stats/aggregates; any new HTTP routes or schema changes.
- Whisper model auto-download; window sampling/throttling policies (one-line change later
  if sustained CPU bothers us).
- Windows/Linux ambient capture (hub inert off-macOS).
