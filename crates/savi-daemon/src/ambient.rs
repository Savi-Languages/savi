//! Ambient exposure pipeline (SV-18 extension): always-on per-process system
//! audio → VAD speech windows → local whisper → language-detected word
//! exposure. NOTHING is stored: audio lives only in in-memory buffers,
//! transcript text is dropped after tokenization, and the only persistent
//! output is the same Level-1 `TokenEncounter` rows `watched`/`heard` write,
//! tagged `source: "ambient:<bundleId>"`.
//!
//! This file starts with the pure pieces (resampler + speech gate); the
//! engine wiring lives below them.

// ── Tuning (spec: docs/superpowers/specs — window/gap/min-speech values) ──

/// A window never grows past this — long monologues cut into chunks whisper
/// handles comfortably.
const MAX_WINDOW_SECS: f32 = 25.0;
/// Trailing silence that closes a window (a natural utterance boundary).
const SILENCE_GAP_SECS: f32 = 1.2;
/// Closed windows shorter than this are noise blips — dropped.
const MIN_SPEECH_SECS: f32 = 2.0;
/// RMS threshold separating speech-ish audio from silence, per ~100 ms frame.
const RMS_THRESHOLD: f32 = 0.01;

// ── Resampler ─────────────────────────────────────────────────────────────

/// Linear-interpolation resample to whisper's native 16 kHz. Quality is
/// deliberately modest — ASR is tolerant, and this runs on every speech
/// window; identity when the input is already 16 kHz.
pub fn resample_to_16k(samples: &[f32], rate_hz: u32) -> Vec<f32> {
    const TARGET: f64 = 16_000.0;
    if rate_hz == TARGET as u32 || samples.is_empty() {
        return samples.to_vec();
    }
    let ratio = rate_hz as f64 / TARGET;
    let out_len = (samples.len() as f64 / ratio).floor() as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let base = pos.floor() as usize;
        let frac = (pos - base as f64) as f32;
        let a = samples[base.min(samples.len() - 1)];
        let b = samples[(base + 1).min(samples.len() - 1)];
        out.push(a + (b - a) * frac);
    }
    out
}

// ── Ambient engaged time (SV-21 M7, prompted by Rosetta Stone) ────────────
//
// The tap already hears apps like Rosetta Stone; encounters record the WORDS
// but nothing recorded the TIME. This folds the same speech windows into
// `EngagementSession { kind: Ambient }` rows: a run of windows from one app in
// one detected language, closed by a minute of silence.
//
// `engaged_ms` covers the speech AND the silences between prompts, up to the
// run gap — the founder's call, and the same rule the flashcard clock applies
// to a paused card: Rosetta's shape is a short prompt followed by the user
// thinking and answering, and that thinking IS the engagement. What is NOT
// credited is silence longer than a minute, which ends the run exactly as
// idleness stops the UI clock.

/// Silence longer than this ends an ambient run — the same idle threshold the
/// engagement clock uses for a paused video.
pub const AMBIENT_RUN_GAP_MS: i64 = 60_000;

/// One speech window's identity + timing, as the sessionizer sees it.
struct AmbientRun {
    bundle_id: String,
    lang: String,
    started_at_ms: i64,
    last_end_ms: i64,
    engaged_ms: i64,
    /// Speech only — the window durations, WITHOUT the thinking gaps that
    /// `engaged_ms` credits. Measured WPM divides by this (SV-30).
    speaking_ms: i64,
    /// Whitespace tokens whisper heard across the run's windows.
    spoken_tokens: i64,
}

/// Folds per-app speech windows into engagement sessions. Pure — the engine
/// drives it, tests drive it directly.
pub struct AmbientSessionizer {
    open: Option<AmbientRun>,
    /// Host UTC offset at construction, stamped onto every emitted session.
    tz_offset_min: i32,
}

impl AmbientSessionizer {
    pub fn new(tz_offset_min: i32) -> Self {
        Self {
            open: None,
            tz_offset_min,
        }
    }

    /// Record one transcribed speech window (`spoken_tokens` = whitespace
    /// tokens whisper heard in it). Returns any session this window CLOSED
    /// (by app change, language change, a long gap, or the 5-minute chunk
    /// cap — sessions are immutable once stored, so long runs must arrive as
    /// several rows, exactly like the UI clock's chunking).
    pub fn push(
        &mut self,
        bundle_id: &str,
        lang: &str,
        window_start_ms: i64,
        window_end_ms: i64,
        spoken_tokens: i64,
    ) -> Option<savi_core::engagement::EngagementSession> {
        use savi_core::engagement::MAX_SESSION_MS;
        let duration = (window_end_ms - window_start_ms).max(0);

        let mut emitted = None;
        let continues = self.open.as_ref().is_some_and(|run| {
            // The thinking gap since the last prompt is part of the credit, so
            // it participates in the cap check too.
            let gap = (window_start_ms - run.last_end_ms)
                .clamp(0, AMBIENT_RUN_GAP_MS + 1);
            run.bundle_id == bundle_id
                && run.lang == lang
                && window_start_ms - run.last_end_ms <= AMBIENT_RUN_GAP_MS
                // Close BEFORE the cap is crossed: the server clamps at
                // MAX_SESSION_MS, so an overshooting row would silently lose
                // the overshoot on ingest.
                && run.engaged_ms + gap + duration <= MAX_SESSION_MS
        });
        if !continues {
            emitted = self.flush();
        }

        match &mut self.open {
            Some(run) => {
                // Prompt + the thinking pause that preceded it (the run-gap
                // check above already bounded the pause at a minute).
                run.engaged_ms +=
                    duration + (window_start_ms - run.last_end_ms).max(0);
                run.last_end_ms = window_end_ms.max(run.last_end_ms);
                run.speaking_ms += duration;
                run.spoken_tokens += spoken_tokens.max(0);
            }
            None => {
                self.open = Some(AmbientRun {
                    bundle_id: bundle_id.to_string(),
                    lang: lang.to_string(),
                    started_at_ms: window_start_ms,
                    last_end_ms: window_end_ms,
                    engaged_ms: duration,
                    speaking_ms: duration,
                    spoken_tokens: spoken_tokens.max(0),
                });
            }
        }
        emitted
    }

    /// Record a voiced BLIP — speech too short to transcribe (a drill prompt,
    /// a one-word confirmation). It cannot OPEN a run: with no transcription
    /// there is no detected language to file it under, and the studied-language
    /// policy gate never ran. But an open run of the same app already proved
    /// its language, and the blip is exactly the kind of prompt the run's
    /// thinking-gap credit exists for — so it extends that run under the same
    /// gap and cap rules. `speaking_ms`/`spoken_tokens` are deliberately NOT
    /// touched: measured WPM must divide by transcribed speech only.
    pub fn extend_if_open(
        &mut self,
        bundle_id: &str,
        start_ms: i64,
        end_ms: i64,
    ) {
        use savi_core::engagement::MAX_SESSION_MS;
        let Some(run) = &mut self.open else { return };
        if run.bundle_id != bundle_id {
            return; // someone else's blip must not stretch this run
        }
        let gap = (start_ms - run.last_end_ms).max(0);
        let duration = (end_ms - start_ms).max(0);
        if gap > AMBIENT_RUN_GAP_MS
            || run.engaged_ms + gap + duration > MAX_SESSION_MS
        {
            return; // past the gap (idle flush will close it) or the row cap
        }
        run.engaged_ms += gap + duration;
        run.last_end_ms = end_ms.max(run.last_end_ms);
    }

    /// Emit the open run if the world has gone quiet — called from the
    /// engine's idle path so sessions land promptly instead of at shutdown.
    pub fn flush_if_idle(
        &mut self,
        now_ms: i64,
    ) -> Option<savi_core::engagement::EngagementSession> {
        match &self.open {
            Some(run) if now_ms - run.last_end_ms > AMBIENT_RUN_GAP_MS => {
                self.flush()
            }
            _ => None,
        }
    }

    /// Emit whatever is open (shutdown).
    pub fn flush(
        &mut self,
    ) -> Option<savi_core::engagement::EngagementSession> {
        let run = self.open.take()?;
        if run.engaged_ms <= 0 {
            return None;
        }
        // Both-or-neither, matching EngagementSession::sanitize — a run whose
        // windows carried no tokens has no WPM datum to offer.
        let has_stats = run.speaking_ms > 0 && run.spoken_tokens > 0;
        Some(savi_core::engagement::EngagementSession {
            id: uuid::Uuid::new_v4().to_string(),
            kind: savi_core::engagement::ActivityKind::Ambient,
            lang: run.lang,
            source: Some(format!("ambient:{}", run.bundle_id)),
            engaged_ms: run.engaged_ms,
            started_at_ms: run.started_at_ms,
            ended_at_ms: run.last_end_ms,
            tz_offset_min: self.tz_offset_min,
            speaking_ms: has_stats.then_some(run.speaking_ms),
            spoken_token_count: has_stats.then_some(run.spoken_tokens),
            gloss_mode: None,
            created_at_ms: run.last_end_ms,
        })
    }
}

/// The host's UTC offset in minutes east, for stamping ambient sessions —
/// they have no webview to ask, unlike every other session producer.
#[cfg(unix)]
pub fn host_tz_offset_min() -> i32 {
    // SAFETY: localtime_r with valid pointers; tm_gmtoff is seconds east of
    // UTC on the BSD/GNU tm struct (macOS and Linux both).
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&now, &mut tm).is_null() {
            return 0;
        }
        (tm.tm_gmtoff / 60) as i32
    }
}

#[cfg(not(unix))]
pub fn host_tz_offset_min() -> i32 {
    0 // Windows daemon has no tap yet; UTC attribution is the honest fallback.
}

// ── Speech gate (energy VAD) ──────────────────────────────────────────────

pub struct SpeechWindow {
    /// At the ORIGINAL sample rate — resample at the transcription boundary.
    pub samples: Vec<f32>,
    pub sample_rate_hz: u32,
    /// Wall-clock of the first speech chunk (becomes `occurred_at_ms`).
    pub started_at_ms: i64,
}

/// What one closed gate window amounts to.
///
/// Sub-[`MIN_SPEECH_SECS`] windows used to be silently dropped — right for
/// transcription (whisper on a one-second blip is wasted work and garbage
/// tokens), wrong for engagement: drill-style apps (Rosetta) speak in
/// sub-2-second prompts with thinking pauses between, so a whole practice
/// phase produced NO windows, the run closed a minute after the lesson intro,
/// and a real session recorded as five minutes. A blip now travels as timing
/// (no samples — nothing will be transcribed) so the sessionizer can keep the
/// app's open run alive.
pub enum GateOutput {
    /// Real speech, bound for transcription.
    Window(SpeechWindow),
    /// Voiced but too short to transcribe — engagement evidence only.
    Blip {
        started_at_ms: i64,
        duration_ms: i64,
    },
}

/// Per-process energy gate. Leading silence never enters; interior silence
/// shorter than the gap is kept (natural pauses); a window closes on a long
/// gap or at [`MAX_WINDOW_SECS`]; closed windows under [`MIN_SPEECH_SECS`]
/// are dropped. Pure and synchronous — the engine drives it.
pub struct SpeechGate {
    sample_rate_hz: u32,
    buf: Vec<f32>,
    started_at_ms: Option<i64>,
    /// Trailing-silence run length, in samples, at the end of `buf`.
    trailing_silence: usize,
}

impl SpeechGate {
    pub fn new(sample_rate_hz: u32) -> Self {
        Self {
            sample_rate_hz: sample_rate_hz.max(1),
            buf: Vec::new(),
            started_at_ms: None,
            trailing_silence: 0,
        }
    }

    fn secs_to_samples(&self, secs: f32) -> usize {
        (secs * self.sample_rate_hz as f32) as usize
    }

    /// Feed a chunk stamped with its arrival wall-clock. Returns a closed
    /// window (or blip) when this chunk completed one.
    pub fn push(&mut self, chunk: &[f32], at_ms: i64) -> Option<GateOutput> {
        // Judge speech vs silence in ~100 ms sub-frames so one long chunk
        // containing both speech and a gap still detects the boundary.
        let frame = (self.sample_rate_hz as usize / 10).max(1);
        let mut closed: Option<GateOutput> = None;

        for sub in chunk.chunks(frame) {
            let rms = (sub.iter().map(|s| s * s).sum::<f32>()
                / sub.len() as f32)
                .sqrt();
            let speech = rms >= RMS_THRESHOLD;

            if self.started_at_ms.is_none() {
                if !speech {
                    continue; // leading silence is discarded
                }
                self.started_at_ms = Some(at_ms);
            }

            self.buf.extend_from_slice(sub);
            self.trailing_silence = if speech {
                0
            } else {
                self.trailing_silence + sub.len()
            };

            let gap =
                self.trailing_silence >= self.secs_to_samples(SILENCE_GAP_SECS);
            let full = self.buf.len() >= self.secs_to_samples(MAX_WINDOW_SECS);
            if (gap || full) && closed.is_none() {
                closed = self.close();
            } else if gap || full {
                // A second window closing inside ONE push is not possible at
                // sane chunk sizes; drop state rather than lose ordering.
                self.reset();
            }
        }
        closed
    }

    /// Close whatever is in progress (subject to the minimum), e.g. when the
    /// source stream ends.
    pub fn flush(&mut self) -> Option<GateOutput> {
        self.close()
    }

    /// Discard any partial window (focus pause: ambient must not carry audio
    /// across a capture session).
    pub fn reset(&mut self) {
        self.buf.clear();
        self.started_at_ms = None;
        self.trailing_silence = 0;
    }

    fn close(&mut self) -> Option<GateOutput> {
        let started_at_ms = self.started_at_ms.take()?;
        let mut samples = std::mem::take(&mut self.buf);
        // The trailing silence run carried the window to its close; it adds
        // nothing to transcription.
        samples.truncate(samples.len().saturating_sub(self.trailing_silence));
        self.trailing_silence = 0;
        let speech_len = samples.len();
        if speech_len == 0 {
            return None;
        }
        if speech_len < self.secs_to_samples(MIN_SPEECH_SECS) {
            // Too short to transcribe, still evidence someone is being
            // spoken to — see [`GateOutput::Blip`].
            return Some(GateOutput::Blip {
                started_at_ms,
                duration_ms: (speech_len as i64 * 1000)
                    / self.sample_rate_hz.max(1) as i64,
            });
        }
        Some(GateOutput::Window(SpeechWindow {
            samples,
            sample_rate_hz: self.sample_rate_hz,
            started_at_ms,
        }))
    }
}

// ── The engine ────────────────────────────────────────────────────────────

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::tap::hub::AmbientEvent;
use crate::tap::ProcessOwner;
use crate::transcribe::Transcriber;
use savi_core::encounter::TokenEncounter;
use savi_core::engagement::EngagementSession;
use savi_core::event::now_ms;

/// Windows waiting for transcription. Bounded; when full the OLDEST window
/// drops — fresher audio beats stale backlog when whisper can't keep up.
const QUEUE_CAP: usize = 3;

/// How often a backlog reports itself. Long enough that a transient stall stays
/// quiet, short enough that a sustained one is visible while it is happening.
const DROP_REPORT_EVERY: Duration = Duration::from_secs(60);

pub struct AmbientHandle {
    stop: Arc<AtomicBool>,
}

impl AmbientHandle {
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

impl Drop for AmbientHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Start the ambient pipeline over a hub event stream: gate thread (VAD per
/// process) + one serial transcription worker. Returns a handle that stops
/// both threads (also on drop).
pub fn start_ambient_engine(
    state: Arc<crate::AppState>,
    transcriber: Arc<dyn Transcriber>,
    events: Receiver<AmbientEvent>,
) -> AmbientHandle {
    let stop = Arc::new(AtomicBool::new(false));
    use crate::EventOwner;
    type Window = (String, ProcessOwner, GateOutput, EventOwner);
    let queue: Arc<Mutex<VecDeque<Window>>> = Arc::default();

    // Gate thread: chunks → per-process SpeechGates → window queue.
    {
        let stop = stop.clone();
        let queue = queue.clone();
        let state = state.clone();
        let _ = std::thread::Builder::new()
            .name("savi-ambient-gate".into())
            .spawn(move || {
                let mut gates: HashMap<String, SpeechGate> = HashMap::new();
                let mut capture = EventOwner::default();
                // Drops are reported as a COUNT on an interval, not one line
                // each. A backlog drops windows as fast as the gate produces
                // them, so per-drop logging buried the terminal in identical
                // lines and still did not answer the only useful question — how
                // much is being lost.
                let mut dropped: u64 = 0;
                let mut last_report = Instant::now();
                loop {
                    if dropped > 0 && last_report.elapsed() >= DROP_REPORT_EVERY
                    {
                        eprintln!(
                            "savi: ambient transcription backlog — dropped \
                         {dropped} window(s) in the last {}s; \
                         that speech was not counted",
                            last_report.elapsed().as_secs()
                        );
                        dropped = 0;
                        last_report = Instant::now();
                    }
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    match events.recv_timeout(Duration::from_millis(100)) {
                        Ok(AmbientEvent::Chunk(tagged)) => {
                            // Excluded audio is dropped before it reaches a
                            // gate, not after windowing: gates are keyed by
                            // bundle id, and several apps legitimately share
                            // one (every WKWebView host reports
                            // `com.apple.WebKit.GPU`). Let our own webview into
                            // the gate and its speech rides out inside a window
                            // tagged as somebody else's.
                            if state.ambient_should_skip(
                                &tagged.bundle_id,
                                tagged.owner,
                            ) {
                                continue;
                            }
                            let chunk = &tagged.chunk;
                            let samples = chunk.samples.len() as i64;
                            let ms = samples * 1000
                                / i64::from(chunk.sample_rate_hz.max(1));
                            let owner = state.outbox.ambient(
                                chunk.captured_at_ms.saturating_sub(ms),
                            );
                            if capture != owner {
                                gates.clear();
                                capture = owner;
                            }
                            let rate = tagged.chunk.sample_rate_hz;
                            let gate = gates
                                .entry(tagged.bundle_id.clone())
                                .or_insert_with(|| SpeechGate::new(rate));
                            if let Some(output) = gate.push(
                                &tagged.chunk.samples,
                                tagged.chunk.captured_at_ms,
                            ) {
                                let mut q = queue.lock().unwrap();
                                if q.len() >= QUEUE_CAP {
                                    // A full queue means whisper is behind on
                                    // REAL windows. A blip is engagement
                                    // bookkeeping — never worth evicting speech
                                    // for.
                                    if matches!(output, GateOutput::Blip { .. })
                                    {
                                        continue;
                                    }
                                    // drop the OLDEST — freshest wins
                                    q.pop_front();
                                    dropped += 1;
                                }
                                q.push_back((
                                    tagged.bundle_id,
                                    tagged.owner,
                                    output,
                                    capture.clone(),
                                ));
                            }
                        }
                        // A capture focus began/ended: partial windows must
                        // never carry audio across a session — clean slate
                        // either way.
                        Ok(AmbientEvent::Paused)
                        | Ok(AmbientEvent::Resumed) => gates.clear(),
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
            });
    }

    // Worker thread: window → whisper → analyzer → TokenEncounters. Raw audio
    // and transcript text both die here; only token rows persist.
    {
        let stop = stop.clone();
        let _ = std::thread::Builder::new()
            .name("savi-ambient-transcribe".into())
            .spawn(move || {
                let tz = host_tz_offset_min();
                let mut sessions = AmbientSessionizer::new(tz);
                let mut run = EventOwner::default();
                let store_session =
                    |owner: &EventOwner, s: EngagementSession| {
                        let mut s = s;
                        if s.sanitize(savi_core::event::now_ms()) {
                            let stored = state
                                .store
                                .lock()
                                .unwrap()
                                .outbox(owner.0.as_deref())
                                .insert_session(&s);
                            if let Err(err) = stored {
                                eprintln!(
                                    "savi: ambient session insert failed: \
                                 {err}"
                                );
                            }
                        }
                    };
                loop {
                    if stop.load(Ordering::Relaxed) {
                        // Shutdown: the open run is real listening — keep it.
                        if let Some(s) = sessions.flush() {
                            store_session(&run, s);
                        }
                        return;
                    }
                    let next = queue.lock().unwrap().pop_front();
                    let Some((bundle_id, owner, output, account)) = next else {
                        // Quiet: land any finished run now rather than at exit.
                        let idle = sessions.flush_if_idle(now_ms());
                        if let Some(s) = idle {
                            store_session(&run, s);
                        }
                        std::thread::sleep(Duration::from_millis(100));
                        continue;
                    };
                    // Re-checked here because the gate's verdict is a snapshot:
                    // a window can span the moment the extension starts
                    // reporting watched lines, and the newer answer is the
                    // right one. Also still cheaper than spending a whisper
                    // call to find out.
                    if state.ambient_should_skip(&bundle_id, owner) {
                        continue;
                    }
                    // A buffered window belongs to its original account,
                    // even if transcription completes after a sign-out.
                    if run != account {
                        if let Some(s) = sessions.flush() {
                            store_session(&run, s);
                        }
                        run = account;
                    }
                    let window = match output {
                        GateOutput::Window(w) => w,
                        GateOutput::Blip {
                            started_at_ms,
                            duration_ms,
                        } => {
                            // Engagement evidence only: no transcription, so no
                            // language verdict of its own — it rides (and can
                            // only ride) an open run whose language already
                            // passed the policy gate. Queued rather than
                            // applied at the gate, so it lands between the
                            // windows it stands between.
                            sessions.extend_if_open(
                                &bundle_id,
                                started_at_ms,
                                started_at_ms + duration_ms,
                            );
                            continue;
                        }
                    };
                    let samples =
                        resample_to_16k(&window.samples, window.sample_rate_hz);
                    let transcription = match transcriber.transcribe(&samples) {
                        Ok(t) => t,
                        Err(e) => {
                            eprintln!(
                                "savi: ambient transcription failed: {e}"
                            );
                            continue;
                        }
                    };
                    if transcription.text.trim().is_empty() {
                        continue;
                    }
                    let lang = crate::normalize_lang(&transcription.lang);
                    // Only languages the user is actually studying. An analyzer
                    // exists for English too, so without this every English
                    // podcast, meeting and video near the machine was
                    // transcribed into word rows nobody will ever look at — the
                    // language selector hides them, but they are still stored,
                    // and still transcribed from the user's surroundings.
                    if !state.ambient_lang_allowed(&lang) {
                        continue;
                    }
                    let Some(analyzer) = state.analyzers.get(&lang) else {
                        // no analyzer for the detected language — drop
                        continue;
                    };
                    let source = Some(format!("ambient:{bundle_id}"));
                    // Engaged time rides the same policy gate as the words: a
                    // window only counts once its speech proved to be in a
                    // language we analyze, so Spotify vocals in English don't
                    // become "learning time" any more than they become
                    // encounters. Duration = the speech itself.
                    let window_ms = (window.samples.len() as i64 * 1000)
                        / window.sample_rate_hz.max(1) as i64;
                    if let Some(s) = sessions.push(
                        &bundle_id,
                        &lang,
                        window.started_at_ms,
                        window.started_at_ms + window_ms,
                        transcription.text.split_whitespace().count() as i64,
                    ) {
                        store_session(&run, s);
                    }
                    let store = state.store.lock().unwrap();
                    let store = store.outbox(run.0.as_deref());
                    let lemmas =
                        analyzer.reportable_lemmas(&transcription.text);
                    for token in lemmas {
                        let mut e = TokenEncounter::new(
                            &lang,
                            &token.surface,
                            source.clone(),
                        );
                        e.reading = token.reading;
                        e.pos = Some(token.pos);
                        e.occurred_at_ms = window.started_at_ms;
                        if let Err(err) = store.insert_encounter(&e) {
                            eprintln!(
                                "savi: ambient encounter insert failed: \
                                 {err}"
                            );
                        }
                    }
                }
            });
    }

    AmbientHandle { stop }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── Ambient exclusions ────────────────────────────────────────────────

    #[test]
    fn ambient_never_records_savi_itself() {
        // The reviewer speaks the target word aloud. Without this the tap
        // hears it and files an encounter for the very word being reviewed —
        // the app grading itself as passive exposure — plus an `ambient`
        // session overlapping the `flashcard` one.
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());
        assert!(
            state.ambient_should_skip("dev.leoncao.savi", ProcessOwner::Other)
        );
        assert!(state.ambient_should_skip(
            "dev.leoncao.savi.helper",
            ProcessOwner::Other
        ));
        // Case-insensitively, since bundle ids arrive as the OS reports them.
        assert!(
            state.ambient_should_skip("DEV.LEONCAO.SAVI", ProcessOwner::Other)
        );
    }

    #[test]
    fn ambient_never_records_our_own_webview_whatever_its_bundle_id_says() {
        // Savi's own webview (the reviewer's TTS, the re-listen player) emits
        // audio from a shared `com.apple.WebKit.GPU` XPC helper, NOT from
        // `dev.leoncao.savi` — so the own-bundle rule above never sees it, and
        // the tap recorded the reviewer's own voice as passive exposure of the
        // very words under review (observed 2026-08-02: 131 s of
        // `ambient:com.apple.WebKit.GPU` overlapping one review session).
        // Ownership, not the bundle id, is what settles this.
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());
        assert!(state.ambient_should_skip(
            "com.apple.WebKit.GPU",
            ProcessOwner::SelfApp
        ));
        // Helpers of ours that report no bundle id at all are still ours.
        assert!(state.ambient_should_skip("", ProcessOwner::SelfApp));
    }

    #[test]
    fn ambient_records_another_apps_webview_audio() {
        // The whole point of attributing by owner: Safari (or any other
        // WKWebView host) playing target-language audio is real exposure. Its
        // helper shares the `com.apple.WebKit.GPU` bundle id with ours —
        // three different apps hold one on a normal desktop — so a blanket
        // WebKit skip threw away everyone else's audio to exclude our own.
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());
        assert!(!state
            .ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::Other));
        assert!(
            !state.ambient_should_skip("com.apple.Safari", ProcessOwner::Other)
        );
    }

    #[test]
    fn unattributable_webview_audio_is_skipped() {
        // If the responsibility lookup is unavailable (a macOS that drops the
        // symbol), our own webview is indistinguishable from Safari's. Losing
        // Safari's ambient minutes is recoverable; grading the reviewer's own
        // voice as exposure of the word under review corrupts the data.
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());
        assert!(state.ambient_should_skip(
            "com.apple.WebKit.GPU",
            ProcessOwner::Unknown
        ));
        // Targeted, not global: an unattributable Spotify is still Spotify.
        assert!(!state
            .ambient_should_skip("com.spotify.client", ProcessOwner::Unknown));
    }

    /// The Windows halves of the three rules above. Same states, same
    /// verdicts, different spellings — the identity namespaces are parallel by
    /// construction (see `tap`'s module docs), and this is what keeps the two
    /// from drifting apart.
    #[test]
    fn the_windows_identities_are_judged_exactly_like_the_macos_ones() {
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());

        // Ours by name: the shipped executable, case-insensitively.
        assert!(state.ambient_should_skip("savi.exe", ProcessOwner::Other));
        assert!(state.ambient_should_skip("Savi.exe", ProcessOwner::Other));

        // Ours by ownership: our WebView2 host is a child of savi.exe, so the
        // reviewer's TTS and the re-listen player land here — the same trap
        // `com.apple.WebKit.GPU` is on macOS.
        assert!(state
            .ambient_should_skip("msedgewebview2.exe", ProcessOwner::SelfApp));

        // Someone ELSE's WebView2 host is real exposure, exactly as another
        // app's WKWebView is.
        assert!(!state
            .ambient_should_skip("msedgewebview2.exe", ProcessOwner::Other));

        // Unattributable webview audio is skipped rather than guessed at.
        assert!(state
            .ambient_should_skip("msedgewebview2.exe", ProcessOwner::Unknown));
        assert!(
            !state.ambient_should_skip("spotify.exe", ProcessOwner::Unknown)
        );

        // Edge the BROWSER is not a webview host: it yields to the extension
        // while watching, and is recorded otherwise.
        assert!(!state.ambient_should_skip("msedge.exe", ProcessOwner::Other));
        state.note_browser_activity();
        assert!(state.ambient_should_skip("msedge.exe", ProcessOwner::Other));
        assert!(state.ambient_should_skip("chrome.exe", ProcessOwner::Other));
        assert!(!state.ambient_should_skip("spotify.exe", ProcessOwner::Other));
    }

    #[test]
    fn nothing_at_all_is_recorded_while_savi_itself_is_playing_audio() {
        // Belt and suspenders over the ownership rule, which is only as good
        // as the platform's attribution — macOS answers by responsible
        // process, Windows will have to answer some other way, and neither is
        // guaranteed. While our own audio is out loud, no process is recorded
        // at all, however it identifies itself and whoever owns it. The cost
        // is real (a Spanish podcast playing behind a review is not counted)
        // and deliberate: those minutes are already credited as `flashcard`.
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());
        state.note_self_audio(true);
        assert!(state
            .ambient_should_skip("com.spotify.client", ProcessOwner::Other));
        assert!(state
            .ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::Other));
        assert!(state.ambient_should_skip(
            "com.rosettastone.Learn",
            ProcessOwner::Other
        ));

        // Released the moment playback stops — not at the end of the hold.
        state.note_self_audio(false);
        assert!(!state
            .ambient_should_skip("com.spotify.client", ProcessOwner::Other));
    }

    #[test]
    fn the_self_audio_hold_expires_when_the_keepalive_stops() {
        // A webview that crashed or was killed mid-utterance never sends its
        // `playing: false`. The hold is a deadline the keepalive refreshes, so
        // ambient comes back on its own instead of staying off forever.
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());
        state.note_self_audio(true);
        state.self_audio_busy_until_ms.store(
            savi_core::event::now_ms() - 1,
            std::sync::atomic::Ordering::Relaxed,
        );
        assert!(!state
            .ambient_should_skip("com.spotify.client", ProcessOwner::Other));
        // …but our own webview is still ours, hold or no hold.
        assert!(state.ambient_should_skip(
            "com.apple.WebKit.GPU",
            ProcessOwner::SelfApp
        ));
    }

    #[test]
    fn ambient_yields_to_the_browser_only_while_it_is_watching() {
        // Watching WITHOUT recording is the common case (saviCaptureEnabled
        // defaults false), and there the extension already captures the show
        // from subtitles — exactly, with real timings. Transcribing the same
        // audio would double-count both the words and the minutes.
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());
        // Idle: a browser playing something savi isn't tracking is fair game.
        assert!(!state.ambient_should_skip(
            "com.google.Chrome.helper",
            ProcessOwner::Other
        ));

        state.note_browser_activity();
        assert!(state.ambient_should_skip(
            "com.google.Chrome.helper",
            ProcessOwner::Other
        ));
        assert!(state
            .ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::Other));

        // …but only the browser. Music and drill apps keep being recorded
        // through the same period — the suppression is targeted, not global.
        assert!(!state
            .ambient_should_skip("com.spotify.client", ProcessOwner::Other));
        assert!(!state.ambient_should_skip(
            "com.rosettastone.Learn",
            ProcessOwner::Other
        ));
    }

    #[test]
    fn the_browser_reprieve_expires() {
        // Watched lines are the heartbeat; when they stop, ambient takes the
        // browser back rather than being suppressed forever.
        let tmp = tempfile::tempdir().unwrap();
        let state = test_state(tmp.path());
        state.browser_busy_until_ms.store(
            savi_core::event::now_ms() - 1,
            std::sync::atomic::Ordering::Relaxed,
        );
        assert!(!state
            .ambient_should_skip("com.google.Chrome", ProcessOwner::Other));
    }

    #[test]
    fn default_ambient_langs_exclude_english_but_keep_every_supported_language()
    {
        // English has an analyzer, so without an explicit list every English
        // podcast near the machine became stored word rows. Dropping the
        // language somebody IS studying would be the worse failure, so the
        // default keeps every language savi can analyze except English — and
        // the webview narrows it to the studied one once it can sign in.
        let langs = crate::default_ambient_langs();
        for supported in ["es", "ja", "fr", "de"] {
            assert!(
                langs.contains(&supported.to_string()),
                "{supported} missing"
            );
        }
        assert!(!langs.contains(&"en".to_string()));
    }

    // ── AmbientSessionizer ────────────────────────────────────────────────

    #[test]
    fn thinking_gaps_between_prompts_count_like_a_paused_flashcard() {
        let mut s = AmbientSessionizer::new(-180);
        // Two 20s prompts with 30s of thinking between them — Rosetta's shape.
        // The founder's rule: that thinking IS the engagement, same as the
        // flashcard clock counting a paused-but-active card.
        assert!(s.push("com.rosettastone", "es", 0, 20_000, 1).is_none());
        assert!(s
            .push("com.rosettastone", "es", 50_000, 70_000, 1)
            .is_none());
        let out = s.flush().expect("an open run flushes");

        assert_eq!(
            out.engaged_ms, 70_000,
            "prompts plus the thinking between them"
        );
        assert_eq!(out.started_at_ms, 0);
        assert_eq!(out.ended_at_ms, 70_000);
        assert_eq!(out.source.as_deref(), Some("ambient:com.rosettastone"));
        assert_eq!(out.kind, savi_core::engagement::ActivityKind::Ambient);
        assert_eq!(out.lang, "es");
        assert_eq!(out.tz_offset_min, -180);
    }

    #[test]
    fn ambient_speech_stats_exclude_the_thinking_gaps() {
        // Measured WPM must divide by SPEECH time, not engaged time — the
        // whole point of tracking the two separately. Same Rosetta shape as
        // above: 20s prompt, 30s thinking, 20s prompt.
        let mut s = AmbientSessionizer::new(0);
        assert!(s.push("rosetta", "es", 0, 20_000, 50).is_none());
        assert!(s.push("rosetta", "es", 50_000, 70_000, 30).is_none());
        let out = s.flush().expect("an open run flushes");

        assert_eq!(out.engaged_ms, 70_000, "credit spans the gap");
        assert_eq!(out.speaking_ms, Some(40_000), "speech does not");
        assert_eq!(out.spoken_token_count, Some(80));
        assert_eq!(out.gloss_mode, None, "the gloss axis is meaningless here");
    }

    #[test]
    fn a_long_silence_closes_the_run() {
        let mut s = AmbientSessionizer::new(0);
        assert!(s.push("app", "es", 0, 10_000, 1).is_none());
        // 61s past the last END → new run; the old one is emitted.
        let closed = s
            .push("app", "es", 10_000 + AMBIENT_RUN_GAP_MS + 1_000, 200_000, 1)
            .unwrap();
        assert_eq!(closed.engaged_ms, 10_000);
        let second = s.flush().unwrap();
        assert_eq!(second.started_at_ms, 10_000 + AMBIENT_RUN_GAP_MS + 1_000);
    }

    #[test]
    fn an_app_or_language_change_closes_the_run() {
        let mut s = AmbientSessionizer::new(0);
        s.push("rosetta", "es", 0, 10_000, 1);
        let closed = s.push("spotify", "es", 11_000, 20_000, 1).unwrap();
        assert_eq!(closed.source.as_deref(), Some("ambient:rosetta"));

        let closed = s.push("spotify", "ja", 21_000, 30_000, 1).unwrap();
        assert_eq!(
            closed.lang, "es",
            "language flip is a different kind of listening"
        );
        assert_eq!(s.flush().unwrap().lang, "ja");
    }

    #[test]
    fn blips_keep_a_run_alive_through_a_drill() {
        // The Rosetta shape: a transcribable lesson intro, then sub-2s prompts
        // with long thinks between — none transcribable, all engagement. The
        // blips extend the run (prompt + preceding think), so the drill phase
        // stops vanishing from learning time.
        let mut s = AmbientSessionizer::new(0);
        assert!(s.push("rosetta", "es", 0, 10_000, 20).is_none());
        let mut at = 10_000;
        for _ in 0..4 {
            at += 50_000; // a 50s think — well inside the run gap
            s.extend_if_open("rosetta", at, at + 1_000); // a one-second prompt
            at += 1_000;
        }
        let closed = s.flush().expect("the run is still open");
        assert_eq!(closed.engaged_ms, at, "thinks + prompts all credited");
        assert_eq!(closed.ended_at_ms, at);
        assert_eq!(
            closed.speaking_ms,
            Some(10_000),
            "blips add no speaking time (WPM stays honest)"
        );
    }

    #[test]
    fn a_blip_alone_opens_no_run() {
        // No transcription → no language verdict → nothing to file it under.
        let mut s = AmbientSessionizer::new(0);
        s.extend_if_open("rosetta", 0, 1_000);
        assert!(s.flush().is_none());
    }

    #[test]
    fn another_apps_blip_does_not_stretch_the_run() {
        let mut s = AmbientSessionizer::new(0);
        assert!(s.push("rosetta", "es", 0, 10_000, 1).is_none());
        s.extend_if_open("spotify", 15_000, 16_000);
        assert_eq!(s.flush().unwrap().engaged_ms, 10_000);
    }

    #[test]
    fn a_blip_past_the_run_gap_does_not_resurrect_the_run() {
        let mut s = AmbientSessionizer::new(0);
        assert!(s.push("rosetta", "es", 0, 10_000, 1).is_none());
        let late = 10_000 + AMBIENT_RUN_GAP_MS + 1;
        s.extend_if_open("rosetta", late, late + 1_000);
        assert_eq!(s.flush().unwrap().engaged_ms, 10_000);
    }

    #[test]
    fn runs_chunk_below_the_server_clamp() {
        use savi_core::engagement::MAX_SESSION_MS;
        // The server clamps engaged_ms at 5 minutes, so the sessionizer must
        // close BEFORE crossing it or the overshoot is silently lost on
        // ingest. 25s prompts + 1s pauses back-to-back, a Rosetta drill.
        let mut s = AmbientSessionizer::new(0);
        let mut emitted = Vec::new();
        for i in 0..30 {
            let start = i * 26_000;
            if let Some(done) =
                s.push("rosetta", "es", start, start + 25_000, 1)
            {
                emitted.push(done);
            }
        }
        emitted.extend(s.flush());

        assert!(emitted.len() >= 2, "a 13-minute drill cannot be one row");
        let total: i64 = emitted.iter().map(|e| e.engaged_ms).sum();
        // Every prompt is credited; the 1s pauses count except across a chunk
        // boundary, where the closed row can't absorb the next pause.
        assert!(
            total >= 30 * 25_000 && total <= 30 * 26_000,
            "chunking must not lose prompt time: {total}"
        );
        for e in &emitted {
            assert!(
                e.engaged_ms <= MAX_SESSION_MS,
                "a chunk above the clamp loses time"
            );
            assert!(e.engaged_ms <= e.ended_at_ms - e.started_at_ms);
        }
    }

    #[test]
    fn idle_flush_lands_a_finished_run_without_waiting_for_shutdown() {
        let mut s = AmbientSessionizer::new(0);
        s.push("rosetta", "es", 0, 10_000, 1);
        assert!(
            s.flush_if_idle(10_000 + AMBIENT_RUN_GAP_MS).is_none(),
            "not idle yet"
        );
        let out = s.flush_if_idle(10_000 + AMBIENT_RUN_GAP_MS + 1).unwrap();
        assert_eq!(out.engaged_ms, 10_000);
        assert!(s.flush().is_none(), "nothing left open");
    }

    #[test]
    fn empty_and_degenerate_runs_emit_nothing() {
        let mut s = AmbientSessionizer::new(0);
        assert!(s.flush().is_none());
        s.push("app", "es", 5_000, 5_000, 1); // zero-length window
        assert!(s.flush().is_none(), "zero engaged ms is not a session");
    }

    #[test]
    fn host_tz_offset_is_a_real_utc_offset() {
        let off = host_tz_offset_min();
        assert!((-14 * 60..=14 * 60).contains(&off), "got {off}");
        assert_eq!(off % 15, 0, "every real zone is a quarter-hour multiple");
    }

    fn tone(secs: f32, rate: u32) -> Vec<f32> {
        (0..(secs * rate as f32) as usize)
            .map(|i| (i as f32 * 0.05).sin() * 0.5)
            .collect()
    }

    fn silence(secs: f32, rate: u32) -> Vec<f32> {
        vec![0.0; (secs * rate as f32) as usize]
    }

    #[test]
    fn resample_halves_and_handles_441() {
        assert_eq!(resample_to_16k(&[0.5; 48_000], 48_000).len(), 16_000);
        let n = resample_to_16k(&[0.5; 44_100], 44_100).len();
        assert!((15_990..=16_010).contains(&n), "44.1k -> {n}");
        assert_eq!(resample_to_16k(&[0.5; 16_000], 16_000).len(), 16_000);
    }

    /// Unwrap a gate result that must be a full transcription window.
    fn window(out: Option<GateOutput>) -> SpeechWindow {
        match out {
            Some(GateOutput::Window(w)) => w,
            Some(GateOutput::Blip { .. }) => {
                panic!("expected a window, got a blip")
            }
            None => panic!("expected a window, got nothing"),
        }
    }

    #[test]
    fn gate_emits_a_window_after_a_silence_gap_and_reports_short_blips() {
        let mut gate = SpeechGate::new(16_000);
        // leading silence discarded
        assert!(gate.push(&silence(1.0, 16_000), 0).is_none());
        // speech accumulating
        assert!(gate.push(&tone(3.0, 16_000), 1_000).is_none());
        let w = window(gate.push(&silence(1.5, 16_000), 4_000));
        assert_eq!(w.started_at_ms, 1_000);
        assert!(
            w.samples.len() >= 3 * 16_000 - 1_600,
            "kept the speech: {}",
            w.samples.len()
        );

        // A short voiced blip (< MIN_SPEECH) is not transcribable, but it IS
        // engagement evidence — a Rosetta drill is made of little else.
        assert!(gate.push(&tone(0.5, 16_000), 10_000).is_none());
        match gate.push(&silence(1.5, 16_000), 10_500) {
            Some(GateOutput::Blip {
                started_at_ms,
                duration_ms,
            }) => {
                assert_eq!(started_at_ms, 10_000);
                assert!(
                    (400..=600).contains(&duration_ms),
                    "blip ms: {duration_ms}"
                );
            }
            other => panic!("expected a blip, got {:?}", other.is_some()),
        }
    }

    #[test]
    fn gate_cuts_at_max_window() {
        let mut gate = SpeechGate::new(16_000);
        let mut cut = None;
        for i in 0..30 {
            if let Some(w) = gate.push(&tone(1.0, 16_000), i * 1_000) {
                cut = Some(w);
                break;
            }
        }
        let w = window(cut);
        assert!(
            (24 * 16_000..=26 * 16_000).contains(&w.samples.len()),
            "window len {}",
            w.samples.len()
        );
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

    // ── Engine tests (fake stream + fake transcriber, real store) ────────

    use crate::tap::hub::TaggedChunk;
    use crate::tap::AudioChunk;
    use crate::transcribe::FakeTranscriber;
    use savi_core::vocab::EventLog; // the `encounters` read seam
    use std::sync::mpsc::SyncSender;

    fn test_state(dir: &std::path::Path) -> Arc<crate::AppState> {
        let config = crate::ServerConfig {
            db_path: dir.join("savi.db"),
            library_dir: dir.to_path_buf(),
            token: "test-token".into(),
            default_lang: "es".into(),
            anki_url: "http://127.0.0.1:1".into(),
            cloud_url: String::new(),
            whisper_model: None,
            ambient_langs: vec!["es".into(), "ja".into()],
        };
        let store = crate::store::EventStore::open(&config.db_path).unwrap();
        Arc::new(crate::AppState {
            outbox: Default::default(),
            store: Mutex::new(store),
            analyzers: savi_core::analyzer::AnalyzerRegistry::new(),
            ambient_langs: std::sync::RwLock::new(config.ambient_langs.clone()),
            config,
            trust: crate::auth_jwt::TrustState::default(),
            audio_engine: crate::capture_audio::AudioEngine::new(),
            tap_factory: Box::new(|_| {
                Box::new(crate::tap::FakeCaptureSource::new(0))
            }),
            tap_hub: crate::tap::hub::TapHub::new(
                Box::new(|_| {
                    Err(crate::tap::CaptureError::Unavailable(
                        "test hub".into(),
                    ))
                }),
                Box::new(Vec::new),
            ),
            browser_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
            self_audio_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
            fault_sink: Default::default(),
            warn_sink: Default::default(),
            audio_off_warned: Default::default(),
            event_sink: Default::default(),
        })
    }

    fn chunk_event(
        bundle: &str,
        samples: Vec<f32>,
        at_ms: i64,
    ) -> AmbientEvent {
        owned_chunk_event(bundle, ProcessOwner::Other, samples, at_ms)
    }

    fn owned_chunk_event(
        bundle: &str,
        owner: ProcessOwner,
        samples: Vec<f32>,
        at_ms: i64,
    ) -> AmbientEvent {
        AmbientEvent::Chunk(TaggedChunk {
            bundle_id: bundle.into(),
            owner,
            chunk: AudioChunk {
                samples,
                sample_rate_hz: 16_000,
                source_app: Some(bundle.into()),
                captured_at_ms: at_ms,
            },
        })
    }

    fn engine_fixture(
        script: Vec<(&str, &str)>,
    ) -> (
        Arc<crate::AppState>,
        Arc<FakeTranscriber>,
        SyncSender<AmbientEvent>,
        AmbientHandle,
        tempfile::TempDir,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        let transcriber = Arc::new(FakeTranscriber::new(script));
        let (tx, rx) = std::sync::mpsc::sync_channel(64);
        let handle =
            start_ambient_engine(state.clone(), transcriber.clone(), rx);
        (state, transcriber, tx, handle, dir)
    }

    fn wait_until<F: FnMut() -> bool>(what: &str, mut cond: F) {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !cond() {
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for {what}"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn ambient_outbox_keeps_older_buffered_chunks_local() {
        let (state, _, tx, handle, _dir) =
            engine_fixture(vec![("es", "hola gato bonito")]);
        state.outbox.bind_since("test", "bob", 7_000);
        tx.send(chunk_event("player", tone(3.0, 16_000), 5_000))
            .unwrap();
        tx.send(chunk_event("player", silence(1.5, 16_000), 8_000))
            .unwrap();
        wait_until("local encounters", || {
            let store = state.store.lock().unwrap();
            store.outbox(None).pending_encounters(10).unwrap().len() == 3
        });
        handle.stop();
        let bob = state.outbox.ambient(9_000);
        let store = state.store.lock().unwrap();
        let outbox = store.outbox(bob.0.as_deref());
        assert!(outbox.pending_encounters(10).unwrap().is_empty());
    }

    #[test]
    fn ambient_outbox_retains_the_owner_while_transcribing() {
        use crate::transcribe::{TranscribeError, Transcription};

        struct Switch(Arc<crate::AppState>);
        impl Transcriber for Switch {
            fn transcribe(
                &self,
                _: &[f32],
            ) -> Result<Transcription, TranscribeError> {
                self.0.outbox.bind("test", "bob");
                Ok(Transcription {
                    lang: "es".into(),
                    text: "hola gato bonito".into(),
                })
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        state.outbox.bind_since("test", "alice", now_ms() - 30_000);
        let alice = state.outbox.ambient(i64::MAX);
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let handle = start_ambient_engine(
            state.clone(),
            Arc::new(Switch(state.clone())),
            rx,
        );
        let start = now_ms() - 10_000;
        tx.send(chunk_event("player", tone(5.0, 16_000), start))
            .unwrap();
        tx.send(chunk_event("player", silence(1.5, 16_000), start + 5_000))
            .unwrap();
        wait_until("transcription", || {
            state.store.lock().unwrap().encounters("es").unwrap().len() == 3
        });
        handle.stop();
        wait_until("flush", || {
            state
                .store
                .lock()
                .unwrap()
                .outbox(alice.0.as_deref())
                .pending_sessions(10)
                .unwrap()
                .len()
                == 1
        });
        let bob = state.outbox.ambient(i64::MAX);
        let store = state.store.lock().unwrap();
        let a = store.outbox(alice.0.as_deref());
        let b = store.outbox(bob.0.as_deref());
        assert_eq!(a.pending_encounters(10).unwrap().len(), 3);
        assert!(b.pending_encounters(10).unwrap().is_empty());
        assert!(b.pending_sessions(10).unwrap().is_empty());
    }

    #[test]
    fn ambient_engine_writes_exposure_from_transcribed_speech() {
        let (state, _t, tx, handle, _dir) =
            engine_fixture(vec![("es", "hola gato bonito")]);

        tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 5_000))
            .unwrap();
        tx.send(chunk_event(
            "com.spotify.client",
            silence(1.5, 16_000),
            8_000,
        ))
        .unwrap();

        wait_until("es encounters", || {
            state.store.lock().unwrap().encounters("es").unwrap().len() == 3
        });
        let encounters = state.store.lock().unwrap().encounters("es").unwrap();
        let surfaces: Vec<&str> =
            encounters.iter().map(|e| e.surface.as_str()).collect();
        assert_eq!(surfaces, vec!["hola", "gato", "bonito"]);
        for e in &encounters {
            assert_eq!(e.source.as_deref(), Some("ambient:com.spotify.client"));
            assert_eq!(e.occurred_at_ms, 5_000, "stamped at window start");
        }
        handle.stop();
    }

    #[test]
    fn ambient_engine_writes_an_engagement_session_on_stop() {
        // The full loop for Rosetta-style listening: speech window → detected
        // language passes the analyzer gate → time lands in the outbox as an
        // `ambient` session, flushed by the worker when the engine stops.
        let (state, _t, tx, handle, _dir) =
            engine_fixture(vec![("es", "hola gato bonito")]);

        tx.send(chunk_event(
            "com.rosettastone.app",
            tone(3.0, 16_000),
            5_000,
        ))
        .unwrap();
        tx.send(chunk_event(
            "com.rosettastone.app",
            silence(1.5, 16_000),
            8_000,
        ))
        .unwrap();
        wait_until("es encounters", || {
            !state
                .store
                .lock()
                .unwrap()
                .encounters("es")
                .unwrap()
                .is_empty()
        });

        handle.stop();
        wait_until("ambient session", || {
            !state
                .store
                .lock()
                .unwrap()
                .outbox(None)
                .pending_sessions(10)
                .unwrap()
                .is_empty()
        });

        let sessions = state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_sessions(10)
            .unwrap();
        assert_eq!(sessions.len(), 1);
        let s = &sessions[0];
        assert_eq!(s.kind, savi_core::engagement::ActivityKind::Ambient);
        assert_eq!(s.lang, "es");
        assert_eq!(s.source.as_deref(), Some("ambient:com.rosettastone.app"));
        assert_eq!(s.started_at_ms, 5_000, "stamped at the window start");
        assert!(s.engaged_ms > 0, "the speech itself is the credit");
        assert!(
            s.engaged_ms <= 3_500,
            "credit is the ~3s of speech, never the wall clock: {}",
            s.engaged_ms
        );
    }

    #[test]
    fn ambient_engine_ignores_our_own_webview_but_keeps_another_apps() {
        // End to end, through the real gate and worker: the reviewer's TTS
        // (our webview, reporting the shared WebKit helper bundle id) must
        // produce no encounters and no session, while a DIFFERENT app's
        // webview audio under the very same bundle id is recorded normally.
        // Both halves matter — v0.40.4 got the first by sacrificing the
        // second.
        let (state, transcriber, tx, handle, _dir) =
            engine_fixture(vec![("es", "hola gato bonito")]);

        tx.send(owned_chunk_event(
            "com.apple.WebKit.GPU",
            ProcessOwner::SelfApp,
            tone(3.0, 16_000),
            5_000,
        ))
        .unwrap();
        tx.send(owned_chunk_event(
            "com.apple.WebKit.GPU",
            ProcessOwner::SelfApp,
            silence(1.5, 16_000),
            8_000,
        ))
        .unwrap();

        // Then the same audio from somebody else's webview.
        tx.send(owned_chunk_event(
            "com.apple.WebKit.GPU",
            ProcessOwner::Other,
            tone(3.0, 16_000),
            20_000,
        ))
        .unwrap();
        tx.send(owned_chunk_event(
            "com.apple.WebKit.GPU",
            ProcessOwner::Other,
            silence(1.5, 16_000),
            23_000,
        ))
        .unwrap();

        wait_until("es encounters", || {
            !state
                .store
                .lock()
                .unwrap()
                .encounters("es")
                .unwrap()
                .is_empty()
        });
        // The worker lands the open session when the engine stops.
        handle.stop();
        wait_until("ambient session", || {
            !state
                .store
                .lock()
                .unwrap()
                .outbox(None)
                .pending_sessions(10)
                .unwrap()
                .is_empty()
        });

        let encounters = state.store.lock().unwrap().encounters("es").unwrap();
        assert_eq!(
            encounters.len(),
            3,
            "only the other app's window is transcribed, once: {encounters:?}"
        );
        for e in &encounters {
            assert_eq!(
                e.occurred_at_ms, 20_000,
                "our own webview's window is not recorded"
            );
        }
        assert_eq!(
            transcriber.calls(),
            1,
            "our own audio never reaches whisper"
        );

        let sessions = state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_sessions(10)
            .unwrap();
        assert_eq!(sessions.len(), 1, "one session, the other app's");
        assert_eq!(sessions[0].started_at_ms, 20_000);
    }

    #[test]
    fn ambient_engine_drops_languages_without_an_analyzer() {
        let (state, transcriber, tx, handle, _dir) =
            engine_fixture(vec![("zz", "mystery words")]);

        tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 0))
            .unwrap();
        tx.send(chunk_event(
            "com.spotify.client",
            silence(1.5, 16_000),
            3_000,
        ))
        .unwrap();

        wait_until("transcriber consulted", || transcriber.calls() >= 1);
        std::thread::sleep(Duration::from_millis(100));
        assert!(state
            .store
            .lock()
            .unwrap()
            .encounters("zz")
            .unwrap()
            .is_empty());
        handle.stop();
    }

    #[test]
    fn pause_discards_partial_windows() {
        let (state, transcriber, tx, handle, _dir) =
            engine_fixture(vec![("es", "no debería salir")]);

        // Speech WITHOUT a closing gap, then a capture focus begins.
        tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 0))
            .unwrap();
        tx.send(AmbientEvent::Paused).unwrap();
        // Post-resume silence: with the partial window discarded there is
        // nothing for this to close.
        tx.send(AmbientEvent::Resumed).unwrap();
        tx.send(chunk_event(
            "com.spotify.client",
            silence(1.5, 16_000),
            5_000,
        ))
        .unwrap();

        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(
            transcriber.calls(),
            0,
            "partial window must not transcribe"
        );
        assert!(state
            .store
            .lock()
            .unwrap()
            .encounters("es")
            .unwrap()
            .is_empty());
        handle.stop();
    }
}
