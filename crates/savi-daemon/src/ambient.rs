//! Ambient exposure pipeline (SV-18 extension): always-on per-process system
//! audio → VAD speech windows → local whisper → language-detected word
//! exposure. NOTHING is stored: audio lives only in in-memory buffers,
//! transcript text is dropped after tokenization, and the only persistent
//! output is the same Level-1 `TokenEncounter` rows `watched`/`heard` write,
//! tagged `source: "ambient:<bundleId>"`.
//!
//! This file starts with the pure pieces (resampler + speech gate); the
//! engine wiring lives below them.

// Tuning in docs/architecture/decisions (window, gap and speech limits)

mod gate;
mod sessionizer;

pub use gate::{resample_to_16k, GateOutput, SpeechGate, SpeechWindow};
#[cfg(not(unix))]
pub use sessionizer::host_tz_offset_min;
#[cfg(unix)]
pub use sessionizer::host_tz_offset_min;
pub use sessionizer::{AmbientSessionizer, AMBIENT_RUN_GAP_MS};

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
mod tests;
