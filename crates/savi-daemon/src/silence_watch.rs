//! Notices that a capture is recording nothing, while it still matters.
//!
//! A Core Audio process tap without the system-audio recording permission does
//! not fail. It is created successfully, it delivers chunks at the right rate,
//! and every sample in them is zero. Nothing downstream can tell that apart
//! from a genuinely quiet room: the wav files have plausible sizes, the
//! manifest records real durations, coverage is claimed in full, and the
//! extension goes on showing "recording".
//!
//! The bill arrives at the end. `condense` subtracts measured silence, finds
//! nothing audible left, and reports `NoSpans` — whose message blames the
//! subtitle file. A whole episode of "La casa de las flores" was watched, taped,
//! and lost that way, and the first sign of trouble was a dialog about
//! subtitles after the fact.
//!
//! This is the missing check: if a capture has produced NOTHING audible after a
//! grace period, say so while the user can still fix it (grant the permission,
//! unmute the tab) and re-watch. It fires at most once per capture, and never
//! once real audio has been heard — a quiet scene mid-episode is not a fault,
//! and only "this capture has never recorded anything" is.

/// Amplitude below which a sample carries no signal. Digital silence is exactly
/// 0.0; this leaves room for dither and a DC offset without ever mistaking real
/// dialogue — quiet speech sits orders of magnitude above it (~-80 dBFS).
const AUDIBLE_FLOOR: f32 = 1.0e-4;

/// How much unbroken nothing before we speak up. Long enough to sit through a
/// silent intro, a paused player, or a slow-starting stream; short enough that
/// the user has lost minutes rather than an episode.
const GRACE_SECS: f32 = 30.0;

/// Watches one capture session's samples for "this has recorded nothing at all".
#[derive(Debug, Default)]
pub struct SilenceWatch {
    /// Consecutive silent samples seen since the capture began.
    silent_samples: u64,
    /// Set forever by the first audible sample — a capture that has produced
    /// real audio is working, and later quiet is content, not a fault.
    heard_audio: bool,
    /// Set when the fault has been announced, so it is announced once.
    reported: bool,
}

impl SilenceWatch {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed a chunk. Returns `true` EXACTLY ONCE, on the chunk that proves this
    /// capture has recorded nothing audible for [`GRACE_SECS`].
    pub fn observe(&mut self, samples: &[f32], sample_rate_hz: u32) -> bool {
        if self.heard_audio || self.reported || sample_rate_hz == 0 {
            return false;
        }
        if samples.iter().any(|s| s.abs() > AUDIBLE_FLOOR) {
            self.heard_audio = true;
            self.silent_samples = 0;
            return false;
        }
        self.silent_samples += samples.len() as u64;
        if (self.silent_samples as f32) < GRACE_SECS * sample_rate_hz as f32 {
            return false;
        }
        self.reported = true;
        true
    }

    /// Whether this capture has ever recorded an audible sample. Lets a caller
    /// (e.g. take finalisation) tell "nothing was playing" from "nothing was
    /// captured" without re-measuring the file.
    pub fn heard_audio(&self) -> bool {
        self.heard_audio
    }
}

/// The user-facing fault text. Kept beside the detector so the wording and the
/// condition cannot drift apart.
pub fn silent_capture_fault() -> crate::CaptureFault {
    crate::CaptureFault {
        title: "Savi is recording silence".to_string(),
        detail: "The recorder is running but no audio is reaching it, so nothing you watch is \
                 being saved. The usual cause is the system-audio recording permission: open \
                 System Settings → Privacy & Security → Screen & System Audio Recording and \
                 enable Savi, then start the episode again. (Also check the tab is not muted \
                 and is playing through this Mac.)"
            .to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 16_000;
    /// One second of digital silence.
    fn silence(secs: f32) -> Vec<f32> {
        vec![0.0; (RATE as f32 * secs) as usize]
    }

    #[test]
    fn stays_quiet_within_the_grace_period() {
        let mut w = SilenceWatch::new();
        assert!(!w.observe(&silence(29.0), RATE));
    }

    #[test]
    fn fires_once_past_the_grace_period() {
        let mut w = SilenceWatch::new();
        assert!(!w.observe(&silence(20.0), RATE));
        assert!(w.observe(&silence(11.0), RATE), "should trip past 30s of nothing");
        // Once told, stay quiet — the user cannot be helped twice.
        assert!(!w.observe(&silence(60.0), RATE));
    }

    #[test]
    fn real_audio_disarms_it_permanently() {
        let mut w = SilenceWatch::new();
        assert!(!w.observe(&silence(25.0), RATE));
        assert!(!w.observe(&[0.2, -0.3], RATE));
        assert!(w.heard_audio());
        // A long quiet stretch after real audio is content, not a fault.
        assert!(!w.observe(&silence(120.0), RATE));
    }

    #[test]
    fn a_whisper_counts_as_audio() {
        // Quiet dialogue must never be mistaken for a dead tap.
        let mut w = SilenceWatch::new();
        assert!(!w.observe(&[0.001, -0.001], RATE));
        assert!(w.heard_audio());
    }

    #[test]
    fn dither_and_dc_offset_do_not_count_as_audio() {
        let mut w = SilenceWatch::new();
        let mut buf = silence(31.0);
        for (i, s) in buf.iter_mut().enumerate() {
            *s = if i % 2 == 0 { 1.0e-6 } else { -1.0e-6 };
        }
        assert!(w.observe(&buf, RATE), "near-zero noise is still nothing");
    }

    #[test]
    fn an_unknown_sample_rate_never_trips() {
        // Better silent than a false alarm we cannot time.
        let mut w = SilenceWatch::new();
        assert!(!w.observe(&silence(120.0), 0));
    }
}
