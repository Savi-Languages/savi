# Ambient Tap Hub + Whisper Exposure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Always-on per-process system-audio capture that turns ambient speech into word-exposure events on device, focusing exclusively on the browser (with zero start delay) while an extension capture session records.

**Architecture:** A `TapHub` owns one single-process Core Audio tap per audio-emitting process and routes tagged chunks to exactly one consumer: the new `AmbientEngine` (VAD → 16 kHz windows → serial whisper-rs worker → language-detected `TokenEncounter`s) in Ambient mode, or the existing capture `AudioEngine` (via a `HubCaptureSource` implementing the untouched `CaptureSource` trait) in Focused mode. `hub.focus()` attaches synchronously inside the `capture/start` request path; the 3 s rescan only repairs drift.

**Tech Stack:** Rust (axum daemon), Core Audio process taps (existing `build_running`/`new_process_tap_description` guts), whisper-rs behind a new `whisper` cargo feature, existing `AnalyzerRegistry`/`EventStore`.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-23-ambient-tap-hub-design.md` (branch `desktop-audio-capture-only-sv-18`; spec + this plan are deleted in the final task — ephemeral by Leon's instruction).
- Raw ambient audio NEVER touches disk; transcript text is never persisted; only `TokenEncounter` rows (source `ambient:<bundleId>`) are written.
- `cargo test -p savi-daemon` must stay green WITHOUT the `whisper` feature or a C++ toolchain; all tests use fakes.
- The `CaptureSource` trait, `AudioEngine`, wav writer, and playback-state routes must not change behavior (existing 260 tests stay green).
- No new HTTP routes, no SQLite/Postgres schema changes, no extension (asbplayer) changes.
- Version bumps to 0.8.0 (`pnpm version:set 0.8.0` + fork wxt.config.ts `0.8.0`) in the final task.
- Commit after every task; never `git merge`/PR-merge (Leon merges).

---

### Task 1: `en` analyzer (savi-core)

**Files:**
- Modify: `crates/savi-core/src/analyzer.rs` (registry arm ~line 106–115; new `mod en` mirroring `mod es` at lines 119–178)

**Interfaces:**
- Produces: `AnalyzerRegistry::get("en") -> Some(Arc<dyn Analyzer>)`, `EnAnalyzer` with `lang() == "en"`, same `AnalyzedToken` contract as `es` (lowercased surface as lemma, `content`/`function` pos, stopword+short-token noise policy).

- [ ] **Step 1: Write the failing tests** — append to the existing `#[cfg(test)] mod tests` in `analyzer.rs`:

```rust
#[test]
fn en_analyzer_reports_content_words_and_filters_function_words() {
    let a = EnAnalyzer;
    let tokens = a.reportable_lemmas("The quick fox is running through the garden");
    let surfaces: Vec<&str> = tokens.iter().map(|t| t.surface.as_str()).collect();
    assert_eq!(surfaces, vec!["quick", "fox", "running", "garden"]);
    assert!(tokens.iter().all(|t| t.pos == "content"));
    assert_eq!(tokens[2].lemma, "running"); // lowercase surface as lemma
}

#[test]
fn en_registry_builds_lazily() {
    let reg = AnalyzerRegistry::new();
    assert_eq!(reg.get("en").map(|a| a.lang()), Some("en"));
}
```

- [ ] **Step 2: Run to verify failure** — `cargo test -p savi-core en_` → FAIL: `EnAnalyzer` not found.
- [ ] **Step 3: Implement** — copy the `es` module shape exactly: `pub use en::EnAnalyzer;` + `mod en` with `pub struct EnAnalyzer;`, an English function-word `STOPWORDS` list (articles/pronouns/prepositions/conjunctions/auxiliaries/common adverbs: a, about, after, all, also, am, an, and, any, are, as, at, be, because, been, before, being, but, by, can, could, did, do, does, doing, down, for, from, had, has, have, having, he, her, here, hers, him, his, how, i, if, in, into, is, it, its, just, me, mine, more, most, my, no, not, now, of, off, on, only, or, other, our, ours, out, over, own, she, should, so, some, such, than, that, the, their, theirs, them, then, there, these, they, this, those, through, to, too, under, until, up, very, was, we, were, what, when, where, which, while, who, whom, why, will, with, would, you, your, yours), identical `analyze()` body (alphabetic-run split, `< 2` chars or stopword ⇒ `function`), `lang() == "en"`. Registry: add `"en" => Some(Arc::new(en::EnAnalyzer) as Arc<dyn Analyzer>),` beside the `es` arm with a comment noting ambient English exposure as the reason.
- [ ] **Step 4: Verify** — `cargo test -p savi-core` → all pass.
- [ ] **Step 5: Commit** — `git add crates/savi-core/src/analyzer.rs && git commit -m "feat(core): English analyzer for ambient exposure"`.

---

### Task 2: Transcriber seam + `whisper` feature

**Files:**
- Create: `crates/savi-daemon/src/transcribe.rs`
- Modify: `crates/savi-daemon/src/lib.rs` (add `pub mod transcribe;`), `crates/savi-daemon/Cargo.toml`

**Interfaces:**
- Produces:
  - `pub struct Transcription { pub lang: String, pub text: String }`
  - `pub trait Transcriber: Send + Sync { fn transcribe(&self, samples_16k_mono: &[f32]) -> Result<Transcription, TranscribeError>; }`
  - `pub enum TranscribeError { Unavailable(String), Failed(String) }` (thiserror)
  - `pub struct FakeTranscriber` (test double): constructed with `FakeTranscriber::new(vec![("es", "hola gato"), ...])`, returns scripted results in order (wrapping), records call count.
  - `#[cfg(feature = "whisper")] pub struct WhisperTranscriber` with `pub fn new(model: &Path) -> Result<Self, TranscribeError>`.
- Consumes: nothing from other tasks.

- [ ] **Step 1: Failing test** (in `transcribe.rs` `#[cfg(test)]`):

```rust
#[test]
fn fake_transcriber_scripts_results_in_order() {
    let fake = FakeTranscriber::new(vec![("es", "hola gato"), ("en", "hello cat")]);
    assert_eq!(fake.transcribe(&[0.0; 16000]).unwrap().lang, "es");
    assert_eq!(fake.transcribe(&[0.0; 16000]).unwrap().text, "hello cat");
    assert_eq!(fake.transcribe(&[0.0; 16000]).unwrap().lang, "es"); // wraps
    assert_eq!(fake.calls(), 3);
}
```

- [ ] **Step 2: Run to fail** — `cargo test -p savi-daemon fake_transcriber` → FAIL (module missing).
- [ ] **Step 3: Implement** `transcribe.rs`: the trait/types above; `FakeTranscriber { script: Vec<(String, String)>, calls: AtomicUsize }`. Then the gated real one:

```rust
#[cfg(feature = "whisper")]
pub struct WhisperTranscriber {
    ctx: whisper_rs::WhisperContext,
}

#[cfg(feature = "whisper")]
impl WhisperTranscriber {
    pub fn new(model: &std::path::Path) -> Result<Self, TranscribeError> {
        let ctx = whisper_rs::WhisperContext::new_with_params(
            model.to_str().ok_or_else(|| TranscribeError::Unavailable("non-utf8 model path".into()))?,
            whisper_rs::WhisperContextParameters::default(),
        )
        .map_err(|e| TranscribeError::Unavailable(format!("whisper model load: {e}")))?;
        Ok(Self { ctx })
    }
}

#[cfg(feature = "whisper")]
impl Transcriber for WhisperTranscriber {
    fn transcribe(&self, samples: &[f32]) -> Result<Transcription, TranscribeError> {
        let mut state = self.ctx.create_state().map_err(|e| TranscribeError::Failed(e.to_string()))?;
        let mut params = whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(Some("auto"));
        params.set_print_progress(false);
        params.set_print_special(false);
        params.set_print_realtime(false);
        state.full(params, samples).map_err(|e| TranscribeError::Failed(e.to_string()))?;
        let lang = whisper_rs::get_lang_str(state.full_lang_id_from_state()
                .map_err(|e| TranscribeError::Failed(e.to_string()))? as i32)
            .unwrap_or("und").to_string();
        let mut text = String::new();
        for i in 0..state.full_n_segments().map_err(|e| TranscribeError::Failed(e.to_string()))? {
            if let Ok(seg) = state.full_get_segment_text(i) { text.push_str(seg.trim()); text.push(' '); }
        }
        Ok(Transcription { lang, text: text.trim().to_string() })
    }
}
```

  (Adapt call names to the pinned whisper-rs version's API — check docs.rs; the executor verifies `cargo check --features whisper` compiles.) `Cargo.toml`: `whisper-rs = { version = "0.14", optional = true }` + `[features] whisper = ["dep:whisper-rs"]`. Also add an `#[ignore]` live test `live_whisper_transcribes` gated `#[cfg(feature = "whisper")]` that loads `SAVI_WHISPER_MODEL` env and transcribes 2 s of synthetic silence (asserts it returns without error).
- [ ] **Step 4: Verify** — `cargo test -p savi-daemon transcribe` passes; `cargo check -p savi-daemon --features whisper` compiles (first run pays the C++ build).
- [ ] **Step 5: Commit** — `feat(daemon): Transcriber seam with whisper-rs behind the whisper feature`.

---

### Task 3: VAD gate + resampler (pure)

**Files:**
- Create: `crates/savi-daemon/src/ambient.rs` (starts with the pure pieces; engine added in Task 5)
- Modify: `crates/savi-daemon/src/lib.rs` (add `pub mod ambient;`)

**Interfaces:**
- Produces:
  - `pub fn resample_to_16k(samples: &[f32], rate_hz: u32) -> Vec<f32>` — linear interpolation, any input rate (44.1 k and 48 k both correct), identity at 16 k.
  - `pub struct SpeechGate` — `SpeechGate::new(sample_rate_hz: u32)`, `fn push(&mut self, chunk: &[f32], at_ms: i64) -> Option<SpeechWindow>`, `fn flush(&mut self) -> Option<SpeechWindow>`, `fn reset(&mut self)`.
  - `pub struct SpeechWindow { pub samples: Vec<f32>, pub sample_rate_hz: u32, pub started_at_ms: i64 }`.
  - Tuning consts (spec values): `MAX_WINDOW_SECS = 25`, `SILENCE_GAP_SECS = 1.2`, `MIN_SPEECH_SECS = 2.0`, `RMS_THRESHOLD = 0.01`.
- Gate semantics: per-chunk RMS ≥ threshold ⇒ speech. Leading silence is discarded; interior silence < gap is kept (natural pauses); a window closes when accumulated audio ≥ MAX_WINDOW or trailing silence ≥ gap; closed windows shorter than MIN_SPEECH are dropped (return `None` but reset state); `flush()` closes any in-progress window subject to MIN_SPEECH; `reset()` drops it.

- [ ] **Step 1: Failing tests** (same file):

```rust
fn tone(secs: f32, rate: u32) -> Vec<f32> {
    (0..(secs * rate as f32) as usize).map(|i| (i as f32 * 0.05).sin() * 0.5).collect()
}
fn silence(secs: f32, rate: u32) -> Vec<f32> { vec![0.0; (secs * rate as f32) as usize] }

#[test]
fn resample_halves_and_handles_441() {
    assert_eq!(resample_to_16k(&[0.5; 48_000], 48_000).len(), 16_000);
    let n = resample_to_16k(&[0.5; 44_100], 44_100).len();
    assert!((15_990..=16_010).contains(&n));
    assert_eq!(resample_to_16k(&[0.5; 16_000], 16_000).len(), 16_000);
}

#[test]
fn gate_emits_a_window_after_a_silence_gap_and_drops_short_blips() {
    let mut gate = SpeechGate::new(16_000);
    assert!(gate.push(&silence(1.0, 16_000), 0).is_none());          // leading silence discarded
    assert!(gate.push(&tone(3.0, 16_000), 1_000).is_none());         // speech accumulating
    let w = gate.push(&silence(1.5, 16_000), 4_000).expect("gap closes the window");
    assert_eq!(w.started_at_ms, 1_000);
    assert!(w.samples.len() >= 3 * 16_000);                          // ≥ the speech, minus nothing material
    // A short blip (< MIN_SPEECH) between gaps yields nothing.
    assert!(gate.push(&tone(0.5, 16_000), 10_000).is_none());
    assert!(gate.push(&silence(1.5, 16_000), 10_500).is_none());
}

#[test]
fn gate_cuts_at_max_window() {
    let mut gate = SpeechGate::new(16_000);
    let mut cut = None;
    for i in 0..30 {
        if let Some(w) = gate.push(&tone(1.0, 16_000), i * 1_000) { cut = Some(w); break; }
    }
    let w = cut.expect("continuous speech must cut at MAX_WINDOW");
    assert!(w.samples.len() >= 24 * 16_000 && w.samples.len() <= 26 * 16_000);
}

#[test]
fn gate_flush_and_reset() {
    let mut gate = SpeechGate::new(16_000);
    gate.push(&tone(3.0, 16_000), 0);
    assert!(gate.flush().is_some());
    gate.push(&tone(3.0, 16_000), 0);
    gate.reset();
    assert!(gate.flush().is_none());
}
```

- [ ] **Step 2: Run to fail** — `cargo test -p savi-daemon ambient::` → FAIL.
- [ ] **Step 3: Implement** — resampler: `let ratio = rate_hz as f64 / 16_000.0;` output index i samples input at `i as f64 * ratio` with linear interpolation between neighbors. Gate: internal state `{ buf: Vec<f32>, started_at_ms: Option<i64>, trailing_silence: usize /* samples */, total: usize }`; RMS computed per pushed chunk in ~100 ms sub-frames so a long chunk containing both speech and silence still detects the gap.
- [ ] **Step 4: Verify** — `cargo test -p savi-daemon ambient` → 4 pass.
- [ ] **Step 5: Commit** — `feat(daemon): ambient VAD gate + resampler (pure)`.

---

### Task 4: TapHub

**Files:**
- Create: `crates/savi-daemon/src/tap/hub.rs`
- Modify: `crates/savi-daemon/src/tap.rs` (add `pub mod hub;` under the existing macos cfg-gate structure — hub itself is cross-platform, its Core Audio spawner is macOS-only), `crates/savi-daemon/src/tap/macos.rs` (export discovery helpers; delete `ProcessTapSource` after Task 6 swaps consumers)

**Interfaces:**
- Consumes: `CaptureSource`, `AudioChunk`, `CaptureError`, `browser_prefixes`, `matches_browser_bundle` (existing, `tap.rs`); macOS discovery internals `discover_matching_processes`-style enumeration + `new_process_tap_description`/`build_running` (existing, `macos.rs`).
- Produces (all on `pub struct TapHub`):
  - `TapHub::new(spawner: TapSpawner, enumerator: ProcessEnumerator) -> Arc<TapHub>` where
    `pub type TapSpawner = Box<dyn Fn(ProcessHandle) -> Result<Box<dyn CaptureSource>, CaptureError> + Send + Sync>;`
    `pub type ProcessEnumerator = Box<dyn Fn() -> Vec<ProcessHandle> + Send + Sync>;`
    `#[derive(Clone, PartialEq, Debug)] pub struct ProcessHandle { pub id: u32, pub bundle_id: String }`
  - `TapHub::system() -> Arc<TapHub>` (macOS: real enumerator/spawner; other OS: empty enumerator — inert)
  - `pub fn start_ambient(&self) -> mpsc::Receiver<AmbientEvent>` — enters Ambient mode, spawns the poll thread (idempotent), returns the ambient stream. `pub struct TaggedChunk { pub bundle_id: String, pub chunk: AudioChunk }`
  - `pub fn focus(&self, prefixes: &'static [&'static str]) -> Result<FocusHandle, CaptureError>` — SYNCHRONOUS enumerate+attach of matching processes (empty match is Ok — drift rescan attaches later); tears down non-matching taps; ambient consumer sees a `ModeChange` sentinel (below).
  - `pub fn unfocus(&self)` — back to Ambient, re-attach all emitting processes on next poll iteration (immediate rescan flag).
  - `FocusHandle { rx: mpsc::Receiver<AudioChunk>, hub: Arc<TapHub> }` — dropped ⇒ `unfocus()` (RAII); exposes `fn source_app(&self) -> Option<String>`.
  - `pub struct HubCaptureSource` implementing `CaptureSource`: `new(hub: Arc<TapHub>, prefixes: &'static [&'static str])`; `start()` → `hub.focus(...)` storing the handle; `stop()` → drops the handle; `poll_chunk()` → drains the handle's rx (≤ 64 per call, matching engine cadence).
  - Ambient channel carries `enum AmbientEvent { Chunk(TaggedChunk), Paused, Resumed }` so the AmbientEngine can discard partial VAD windows on pause.
- Poll thread: every ~20 ms polls all live taps, routes chunks by mode; every 3 s (or when the immediate-rescan flag is set) re-enumerates and diffs taps (add new emitters, drop vanished, rebuild changed ids).

- [ ] **Step 1: Failing tests** (`hub.rs` `#[cfg(test)]`, fake spawner/enumerator — any OS): script an enumerator returning `[{1, "com.spotify.client"}, {2, "com.google.Chrome.helper"}]`; spawner returns endless 100-sample sources (reuse the `EndlessSource` pattern from `capture_audio.rs` tests, tagged via `AudioChunk::source_app`). Tests:
  1. `ambient_mode_streams_all_processes_tagged` — `start_ambient()`, wait, receive `Chunk`s with both bundle ids.
  2. `focus_is_synchronous_and_exclusive` — `focus(browser_prefixes(None))` returns Ok; the `FocusHandle` rx yields chunks (only Chrome's); ambient rx yields `Paused` then no further `Chunk`s; spotify tap's `stop()` was called (fake records it).
  3. `unfocus_resumes_ambient` — drop the handle; ambient rx yields `Resumed` then Spotify chunks again.
  4. `focus_with_no_match_is_ok_and_attaches_on_rescan` — enumerator scripted to add the Chrome process only on its 2nd call; `focus()` with zero matches returns Ok; after the (test-shortened) rescan interval the handle rx yields chunks. Make the rescan interval injectable: `TapHub::new_with_intervals(spawner, enumerator, poll: Duration, rescan: Duration)`.
  5. `hub_capture_source_adapts_the_trait` — `HubCaptureSource::start/poll_chunk/stop` round-trip; after `stop()`, ambient resumes.
- [ ] **Step 2: Run to fail** — `cargo test -p savi-daemon tap::hub` → FAIL.
- [ ] **Step 3: Implement** — `HubInner { mode, taps: HashMap<u32, LiveTap>, ambient_tx, focus_tx, rescan_now: bool }` behind `Mutex`, condvar or flag checked by the poll thread; `focus()` locks, switches mode, drops non-matching `LiveTap`s (their `Drop` stops the source), enumerates + spawns matching, stores `focus_tx`, returns handle. Bounded channels (cap 256) with drop-on-full (ambient) — never block the poll thread.
- [ ] **Step 4: macOS spawner** — in `hub.rs` under `#[cfg(target_os = "macos")]`: enumerator = `list_process_objects()` + `process_bundle_id()` (make both `pub(crate)` in `macos.rs`); spawner = `new_process_tap_description(&[handle.id])` + `build_running` wrapped in a tiny `SingleProcessTap` struct implementing `CaptureSource` (start is a no-op — already running; `poll_chunk` drains its `Running.rx` exactly like `CoreAudioTapSource::poll_chunk`; `stop` drops `Running`). Make `build_running` and `new_process_tap_description` `pub(crate)`.
- [ ] **Step 5: Verify** — `cargo test -p savi-daemon tap` → all pass (old tap tests + 5 new).
- [ ] **Step 6: Commit** — `feat(daemon): TapHub — per-process system taps with ambient/focused routing`.

---

### Task 5: AmbientEngine

**Files:**
- Modify: `crates/savi-daemon/src/ambient.rs` (add the engine to the Task-3 file)

**Interfaces:**
- Consumes: `TapHub::start_ambient` (`AmbientEvent` stream, Task 4), `SpeechGate`/`resample_to_16k` (Task 3), `Transcriber` (Task 2), `AnalyzerRegistry` + `EventStore::insert_encounter` + `TokenEncounter` (existing), `normalize_lang` (make the existing `lib.rs` fn `pub(crate)`).
- Produces: `pub fn start_ambient_engine(state: Arc<AppState>, transcriber: Arc<dyn Transcriber>) -> AmbientHandle` — spawns two threads (gate thread consuming the hub stream; transcription worker over a bounded window queue, cap 3, drop-oldest with `eprintln`). `AmbientHandle { pub fn stop(&self) }` for tests. Encounters: `source = format!("ambient:{bundle_id}")`, `occurred_at_ms = window.started_at_ms` (wall clock captured at chunk receipt), lang = `normalize_lang(&transcription.lang)`, skipped when `state.analyzers.get(lang)` is `None` or text is blank.
- On `AmbientEvent::Paused`: `gate.reset()` per process (partial windows discarded). On `Resumed`: clean slate.

- [ ] **Step 1: Failing test** (uses `make_state`-style fixture — reuse `tests.rs` helpers via a small `#[cfg(test)]` local fixture constructing `AppState` exactly as `tests.rs::make_state` does, `xx` FakeAnalyzer preloaded, plus preloading `es`): feed a scripted ambient stream (a test `mpsc::Sender<AmbientEvent>` injected via `start_ambient_engine_with_stream(state, transcriber, rx)` — the public fn delegates to this seam with the hub's stream) with 3 s of tone chunks tagged `com.spotify.client` at 16 kHz then a 1.5 s silence; `FakeTranscriber::new(vec![("es", "hola gato bonito")])`; wait ≤ 5 s for encounters: store contains `es` encounters `gato`, `bonito` (hola is… not a stopword — assert exact surfaces `["hola","gato","bonito"]` minus stopwords: none of these are stopwords, expect all 3) with `source == Some("ambient:com.spotify.client")`. Second test: transcription lang `"xx-weird"` (no analyzer after normalize) writes nothing. Third: `Paused` mid-speech discards the partial window (no encounters).
- [ ] **Step 2: Run to fail** — `cargo test -p savi-daemon ambient_engine` → FAIL.
- [ ] **Step 3: Implement** — gate thread: `HashMap<String /*bundle*/, SpeechGate>`; on `Chunk` push samples (rate from chunk; resample happens at window close: `resample_to_16k(&window.samples, window.sample_rate_hz)`); on window close → try_send to worker queue (drop-oldest = `try_recv` one then send). Worker: recv window → `transcriber.transcribe` → analyzer loop → `state.store.lock().unwrap().insert_encounter(&e)`. All errors `eprintln` + continue.
- [ ] **Step 4: Verify** — `cargo test -p savi-daemon ambient` → all pass.
- [ ] **Step 5: Commit** — `feat(daemon): AmbientEngine — ambient speech to word exposure, nothing stored`.

---

### Task 6: Integration — AppState/serve wiring, config, factory swap

**Files:**
- Modify: `crates/savi-daemon/src/lib.rs` (AppState fields, `serve()`, `ServerConfig`), `crates/savi-daemon/src/tap.rs` + `tap/macos.rs` (remove `ProcessTapSource`; `browser_tap_source` deleted), `crates/savi-daemon/src/tests.rs` (factory fixtures), `apps/desktop/src-tauri/src/lib.rs` (`whisper_model` in `DaemonSettings` with `#[serde(default)]`, feeds `ServerConfig`), `apps/desktop/src-tauri/Cargo.toml` (`savi-daemon = { ..., features = ["whisper"] }`)

**Interfaces:**
- `ServerConfig` gains `pub whisper_model: Option<PathBuf>` (serde default; shell default-probes `<app-data>/models/ggml-small.bin` when unset and the file exists).
- `AppState` gains `pub tap_hub: Arc<TapHub>`; `tap_factory`'s default becomes `Box::new({ let hub = tap_hub.clone(); move |hint| Box::new(HubCaptureSource::new(hub.clone(), browser_prefixes(hint))) })` — signature unchanged, so routes/engine/tests compile untouched.
- `serve()` calls `start_ambient_if_configured(&state)`: builds `WhisperTranscriber` (feature + model present) else logs one line and skips; non-macOS skips.

- [ ] **Step 1: Failing test** — in `tests.rs`: `capture_start_focuses_the_hub_and_finish_unfocuses`: build a `capture_test_env` whose state uses a fake-spawner `TapHub` (extend the env helper with `capture_test_env_with_hub(hub)`), POST `capture/start` `audio:true` → 200 + `audio.state == "recording"`; assert the hub is in Focused mode (`hub.is_focused()` — add this small inspector `pub fn is_focused(&self) -> bool`); POST subtitles + finish → hub back to Ambient.
- [ ] **Step 2: Run to fail**, **Step 3: implement wiring** (AppState::new constructs `TapHub::system()`; test constructors take a hub), **Step 4: full suite** — `cargo test -p savi-daemon` all green, `cargo test -p savi-core` green, `cargo check -p savi-daemon --features whisper` compiles.
- [ ] **Step 5: Shell config** — `DaemonSettings` field + default-probe; desktop Cargo enables the `whisper` feature; `cargo check -p savi-desktop` (or the tauri crate name) compiles.
- [ ] **Step 6: Commit** — `feat(daemon): wire TapHub + ambient engine into AppState/serve; whisper feature in desktop shell`.

---

### Task 7: Docs + version + cleanup + push

**Files:**
- Modify: `docs/daemon-api/README.md` (concepts: ambient capture paragraph), `docs/database/*token-encounters*` page if present (`ambient:<bundleId>` source form), `docs/daemon-api/post-events-watched.md` Related list (mention ambient sibling)
- Delete: `docs/superpowers/specs/2026-07-23-ambient-tap-hub-design.md`, `docs/superpowers/plans/2026-07-23-ambient-tap-hub.md` (ephemeral per Leon)
- Version: `pnpm version:set 0.8.0` (savi) + `extension/wxt.config.ts` → `'0.8.0'` (asbplayer, lockstep chore commit)

- [ ] **Step 1: Docs** — concepts paragraph: always-on per-process tap, ambient → on-device whisper → `ambient:` encounters, never stored, paused during capture focus; note the `whisper` feature + model path config.
- [ ] **Step 2: Version bumps** — run `pnpm version:set 0.8.0`; `pnpm version:check`; asbplayer wxt bump + commit in that repo.
- [ ] **Step 3: Final verification** — savi: `cargo test -p savi-core`, `cargo test -p savi-daemon`, `pnpm --filter @savi/ui test`, `pnpm --filter @savi/desktop test`. asbplayer: `yarn compile && yarn jest` (should be untouched-green).
- [ ] **Step 4: Remove spec + plan docs** — `git rm docs/superpowers/specs/2026-07-23-ambient-tap-hub-design.md docs/superpowers/plans/2026-07-23-ambient-tap-hub.md` (content lives in module docs + PR description).
- [ ] **Step 5: Commit + push both repos**; update savi PR #10 description (ambient section) via `gh pr edit`.
