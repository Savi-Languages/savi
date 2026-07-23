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
}
