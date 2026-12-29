use super::*;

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
    pub(super) sample_rate_hz: u32,
    buf: Vec<f32>,
    pub(super) started_at_ms: Option<i64>,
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
