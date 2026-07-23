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

// ── Speech gate (energy VAD) ──────────────────────────────────────────────

pub struct SpeechWindow {
    /// At the ORIGINAL sample rate — resample at the transcription boundary.
    pub samples: Vec<f32>,
    pub sample_rate_hz: u32,
    /// Wall-clock of the first speech chunk (becomes `occurred_at_ms`).
    pub started_at_ms: i64,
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
    /// window when this chunk completed one.
    pub fn push(&mut self, chunk: &[f32], at_ms: i64) -> Option<SpeechWindow> {
        // Judge speech vs silence in ~100 ms sub-frames so one long chunk
        // containing both speech and a gap still detects the boundary.
        let frame = (self.sample_rate_hz as usize / 10).max(1);
        let mut closed: Option<SpeechWindow> = None;

        for sub in chunk.chunks(frame) {
            let rms = (sub.iter().map(|s| s * s).sum::<f32>() / sub.len() as f32).sqrt();
            let speech = rms >= RMS_THRESHOLD;

            if self.started_at_ms.is_none() {
                if !speech {
                    continue; // leading silence is discarded
                }
                self.started_at_ms = Some(at_ms);
            }

            self.buf.extend_from_slice(sub);
            self.trailing_silence = if speech { 0 } else { self.trailing_silence + sub.len() };

            let gap = self.trailing_silence >= self.secs_to_samples(SILENCE_GAP_SECS);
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
    pub fn flush(&mut self) -> Option<SpeechWindow> {
        self.close()
    }

    /// Discard any partial window (focus pause: ambient must not carry audio
    /// across a capture session).
    pub fn reset(&mut self) {
        self.buf.clear();
        self.started_at_ms = None;
        self.trailing_silence = 0;
    }

    fn close(&mut self) -> Option<SpeechWindow> {
        let started_at_ms = self.started_at_ms.take()?;
        let mut samples = std::mem::take(&mut self.buf);
        // The trailing silence run carried the window to its close; it adds
        // nothing to transcription.
        samples.truncate(samples.len().saturating_sub(self.trailing_silence));
        self.trailing_silence = 0;
        let speech_len = samples.len();
        if speech_len < self.secs_to_samples(MIN_SPEECH_SECS) {
            return None; // a blip — dropped
        }
        Some(SpeechWindow {
            samples,
            sample_rate_hz: self.sample_rate_hz,
            started_at_ms,
        })
    }
}

// ── The engine ────────────────────────────────────────────────────────────

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::tap::hub::AmbientEvent;
use crate::transcribe::Transcriber;
use savi_core::encounter::TokenEncounter;

/// Windows waiting for transcription. Bounded; when full the OLDEST window
/// drops — fresher audio beats stale backlog when whisper can't keep up.
const QUEUE_CAP: usize = 3;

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
    let queue: Arc<Mutex<VecDeque<(String, SpeechWindow)>>> = Arc::default();

    // Gate thread: chunks → per-process SpeechGates → window queue.
    {
        let stop = stop.clone();
        let queue = queue.clone();
        let _ = std::thread::Builder::new().name("savi-ambient-gate".into()).spawn(move || {
            let mut gates: HashMap<String, SpeechGate> = HashMap::new();
            loop {
                if stop.load(Ordering::Relaxed) {
                    return;
                }
                match events.recv_timeout(Duration::from_millis(100)) {
                    Ok(AmbientEvent::Chunk(tagged)) => {
                        let rate = tagged.chunk.sample_rate_hz;
                        let gate = gates
                            .entry(tagged.bundle_id.clone())
                            .or_insert_with(|| SpeechGate::new(rate));
                        if let Some(window) =
                            gate.push(&tagged.chunk.samples, tagged.chunk.captured_at_ms)
                        {
                            let mut q = queue.lock().unwrap();
                            if q.len() >= QUEUE_CAP {
                                q.pop_front(); // drop the OLDEST — freshest wins
                                eprintln!("savi: ambient transcription backlog — dropped a window");
                            }
                            q.push_back((tagged.bundle_id, window));
                        }
                    }
                    // A capture focus began/ended: partial windows must never
                    // carry audio across a session — clean slate either way.
                    Ok(AmbientEvent::Paused) | Ok(AmbientEvent::Resumed) => gates.clear(),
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
        let _ = std::thread::Builder::new().name("savi-ambient-transcribe".into()).spawn(
            move || loop {
                if stop.load(Ordering::Relaxed) {
                    return;
                }
                let next = queue.lock().unwrap().pop_front();
                let Some((bundle_id, window)) = next else {
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                };
                let samples = resample_to_16k(&window.samples, window.sample_rate_hz);
                let transcription = match transcriber.transcribe(&samples) {
                    Ok(t) => t,
                    Err(e) => {
                        eprintln!("savi: ambient transcription failed: {e}");
                        continue;
                    }
                };
                if transcription.text.trim().is_empty() {
                    continue;
                }
                let lang = crate::normalize_lang(&transcription.lang);
                let Some(analyzer) = state.analyzers.get(&lang) else {
                    continue; // no analyzer for the detected language — drop
                };
                let source = Some(format!("ambient:{bundle_id}"));
                let store = state.store.lock().unwrap();
                for token in analyzer.reportable_lemmas(&transcription.text) {
                    let mut e = TokenEncounter::new(&lang, &token.surface, source.clone());
                    e.reading = token.reading;
                    e.pos = Some(token.pos);
                    e.occurred_at_ms = window.started_at_ms;
                    if let Err(err) = store.insert_encounter(&e) {
                        eprintln!("savi: ambient encounter insert failed: {err}");
                    }
                }
            },
        );
    }

    AmbientHandle { stop }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(secs: f32, rate: u32) -> Vec<f32> {
        (0..(secs * rate as f32) as usize).map(|i| (i as f32 * 0.05).sin() * 0.5).collect()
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

    #[test]
    fn gate_emits_a_window_after_a_silence_gap_and_drops_short_blips() {
        let mut gate = SpeechGate::new(16_000);
        assert!(gate.push(&silence(1.0, 16_000), 0).is_none()); // leading silence discarded
        assert!(gate.push(&tone(3.0, 16_000), 1_000).is_none()); // speech accumulating
        let w = gate.push(&silence(1.5, 16_000), 4_000).expect("gap closes the window");
        assert_eq!(w.started_at_ms, 1_000);
        assert!(w.samples.len() >= 3 * 16_000 - 1_600, "kept the speech: {}", w.samples.len());

        // A short blip (< MIN_SPEECH) between gaps yields nothing.
        assert!(gate.push(&tone(0.5, 16_000), 10_000).is_none());
        assert!(gate.push(&silence(1.5, 16_000), 10_500).is_none());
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
        let w = cut.expect("continuous speech must cut at MAX_WINDOW");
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
        };
        let store = crate::store::EventStore::open(&config.db_path).unwrap();
        Arc::new(crate::AppState {
            store: Mutex::new(store),
            analyzers: savi_core::analyzer::AnalyzerRegistry::new(),
            config,
            trust: crate::auth_jwt::TrustState::default(),
            audio_engine: crate::capture_audio::AudioEngine::new(),
            tap_factory: Box::new(|_| Box::new(crate::tap::FakeCaptureSource::new(0))),
            tap_hub: crate::tap::hub::TapHub::new(
                Box::new(|_| Err(crate::tap::CaptureError::Unavailable("test hub".into()))),
                Box::new(Vec::new),
            ),
        })
    }

    fn chunk_event(bundle: &str, samples: Vec<f32>, at_ms: i64) -> AmbientEvent {
        AmbientEvent::Chunk(TaggedChunk {
            bundle_id: bundle.into(),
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
    ) -> (Arc<crate::AppState>, Arc<FakeTranscriber>, SyncSender<AmbientEvent>, AmbientHandle, tempfile::TempDir)
    {
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        let transcriber = Arc::new(FakeTranscriber::new(script));
        let (tx, rx) = std::sync::mpsc::sync_channel(64);
        let handle = start_ambient_engine(state.clone(), transcriber.clone(), rx);
        (state, transcriber, tx, handle, dir)
    }

    fn wait_until<F: FnMut() -> bool>(what: &str, mut cond: F) {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !cond() {
            assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn ambient_engine_writes_exposure_from_transcribed_speech() {
        let (state, _t, tx, handle, _dir) = engine_fixture(vec![("es", "hola gato bonito")]);

        tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 5_000)).unwrap();
        tx.send(chunk_event("com.spotify.client", silence(1.5, 16_000), 8_000)).unwrap();

        wait_until("es encounters", || {
            state.store.lock().unwrap().encounters("es").unwrap().len() == 3
        });
        let encounters = state.store.lock().unwrap().encounters("es").unwrap();
        let surfaces: Vec<&str> = encounters.iter().map(|e| e.surface.as_str()).collect();
        assert_eq!(surfaces, vec!["hola", "gato", "bonito"]);
        for e in &encounters {
            assert_eq!(e.source.as_deref(), Some("ambient:com.spotify.client"));
            assert_eq!(e.occurred_at_ms, 5_000, "stamped at window start");
        }
        handle.stop();
    }

    #[test]
    fn ambient_engine_drops_languages_without_an_analyzer() {
        let (state, transcriber, tx, handle, _dir) = engine_fixture(vec![("zz", "mystery words")]);

        tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 0)).unwrap();
        tx.send(chunk_event("com.spotify.client", silence(1.5, 16_000), 3_000)).unwrap();

        wait_until("transcriber consulted", || transcriber.calls() >= 1);
        std::thread::sleep(Duration::from_millis(100));
        assert!(state.store.lock().unwrap().encounters("zz").unwrap().is_empty());
        handle.stop();
    }

    #[test]
    fn pause_discards_partial_windows() {
        let (state, transcriber, tx, handle, _dir) = engine_fixture(vec![("es", "no debería salir")]);

        // Speech WITHOUT a closing gap, then a capture focus begins.
        tx.send(chunk_event("com.spotify.client", tone(3.0, 16_000), 0)).unwrap();
        tx.send(AmbientEvent::Paused).unwrap();
        // Post-resume silence: with the partial window discarded there is
        // nothing for this to close.
        tx.send(AmbientEvent::Resumed).unwrap();
        tx.send(chunk_event("com.spotify.client", silence(1.5, 16_000), 5_000)).unwrap();

        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(transcriber.calls(), 0, "partial window must not transcribe");
        assert!(state.store.lock().unwrap().encounters("es").unwrap().is_empty());
        handle.stop();
    }
}
