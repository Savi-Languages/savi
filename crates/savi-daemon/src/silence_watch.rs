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
//! subtitle file. A whole episode of "La casa de las flores" was watched,
//! taped, and lost that way, and the first sign of trouble was a dialog about
//! subtitles after the fact.
//!
//! This is the missing check, in two halves:
//!
//! - A capture that has produced NOTHING audible after a short grace period is
//!   a dead tap from the start — say so while the user can still fix it (grant
//!   the permission, unmute the tab) and re-watch.
//! - A capture that heard real audio and then records nothing but digital
//!   silence for MINUTES is a tap that died mid-episode. The original design
//!   treated the first audible sample as proof of health forever — and a
//!   24-minute watch of "GO!" S01E09 sailed through on 3.45 audible seconds,
//!   condensing to a 42 KB stub that sat in the library for a week as
//!   "0 lines · 0:00". Quiet SCENES are short; unbroken digital zeros for five
//!   minutes are not content.
//!
//! Each half fires at most once, and a capture raises at most one fault total
//! — the user cannot be helped twice.

/// Amplitude below which a sample carries no signal. Digital silence is exactly
/// 0.0; this leaves room for dither and a DC offset without ever mistaking real
/// dialogue — quiet speech sits orders of magnitude above it (~-80 dBFS).
const AUDIBLE_FLOOR: f32 = 1.0e-4;

/// How much unbroken nothing before we speak up about a capture that has NEVER
/// been audible. Long enough to sit through a silent intro, a paused player, or
/// a slow-starting stream; short enough that the user has lost minutes rather
/// than an episode.
const GRACE_SECS: f32 = 30.0;

/// How much unbroken digital silence AFTER real audio before we call the tap
/// dead mid-capture. Far longer than [`GRACE_SECS`]: quiet scenes and dialogue
/// gaps are content, and a paused player may keep the stream open pumping
/// zeros — five minutes of literal digital silence is neither.
const REARM_SILENCE_SECS: f32 = 300.0;

/// Watches one capture session's samples for "this is recording nothing".
#[derive(Debug, Default)]
pub struct SilenceWatch {
    /// Consecutive silent seconds seen since the last audible one (or since
    /// the capture began).
    silent_seconds: f64,
    recovery_seconds: f64,
    recovery_attempts: u8,
    /// Set by the first audible sample. Switches the watch from the "dead from
    /// the start" grace period to the far longer mid-capture threshold — and
    /// tells the caller which fault to raise.
    heard_audio: bool,
    /// Set when a fault has been announced, so a capture announces at most one.
    reported: bool,
}

impl SilenceWatch {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed a chunk. Returns `true` AT MOST ONCE per capture, on the chunk
    /// that proves the tap is recording nothing: after [`GRACE_SECS`] when the
    /// capture has never been audible, or after [`REARM_SILENCE_SECS`] of
    /// unbroken silence when it once was ([`Self::heard_audio`] says which).
    pub fn observe(&mut self, samples: &[f32], sample_rate_hz: u32) -> bool {
        if self.reported || sample_rate_hz == 0 {
            return false;
        }
        if samples.iter().any(|s| s.abs() > AUDIBLE_FLOOR) {
            self.heard_audio = true;
            self.silent_seconds = 0.0;
            self.recovery_seconds = 0.0;
            return false;
        }
        self.silent_seconds += samples.len() as f64 / sample_rate_hz as f64;
        self.recovery_seconds += samples.len() as f64 / sample_rate_hz as f64;
        let threshold = if self.heard_audio {
            REARM_SILENCE_SECS
        } else {
            GRACE_SECS
        };
        if self.silent_seconds < threshold as f64 {
            return false;
        }
        self.reported = true;
        true
    }

    /// At most three reconnects per recording, separated by 30 seconds of
    /// captured silence. Call after observe, only while a segment is open.
    /// Never reconnect just because the player is paused or before first audio.
    pub fn take_recovery_request(&mut self) -> bool {
        if !self.heard_audio
            || self.reported
            || self.recovery_attempts >= 3
            || self.recovery_seconds < 30.0
        {
            return false;
        }
        self.recovery_attempts += 1;
        self.recovery_seconds = 0.0;
        true
    }

    /// Whether this capture has ever recorded an audible sample. Lets a caller
    /// tell "the tap was dead from the start" from "the tap died mid-capture"
    /// — two different faults with two different remedies.
    pub fn heard_audio(&self) -> bool {
        self.heard_audio
    }
}

/// The dead-from-the-start fault. Kept beside the detector so the wording and
/// the condition cannot drift apart.
pub fn silent_capture_fault() -> crate::CaptureFault {
    crate::CaptureFault {
        code: "recording_silence".to_string(),
        title: "Savi is recording silence".to_string(),
        detail: "The recorder is running but no audio is reaching it, so \
         nothing you watch is \
                 being saved. The usual cause is the system-audio recording \
                  permission: open \
                 System Settings → Privacy & Security → Screen & System Audio \
                  Recording and \
                 enable Savi, then start the episode again. (Also check the \
                  tab is not muted \
                 and is playing through this Mac.)"
            .to_string(),
    }
}

/// The died-mid-capture fault: the tap WAS working — permission advice would
/// be wrong — and everything from the moment it went quiet is being lost.
pub fn went_silent_fault() -> crate::CaptureFault {
    crate::CaptureFault {
        code: "went_silent".to_string(),
        title: "Savi lost the audio mid-recording".to_string(),
        detail: "The recorder heard this episode fine, then got nothing but \
         silence for over \
                 five minutes — everything since then is not being saved. If \
                  the show was \
                 simply paused, ignore this. Otherwise stop and restart the \
                  episode (a \
                 re-watch resumes the same recording), and check the tab is \
                  still playing \
                 through this Mac."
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
    fn recovery_is_early_bounded_and_only_after_audio() {
        let mut w = SilenceWatch::new();
        w.observe(&silence(20.0), RATE);
        assert!(!w.take_recovery_request());
        w.observe(&[0.2], RATE);
        w.observe(&silence(29.0), RATE);
        assert!(!w.take_recovery_request());
        w.observe(&silence(1.0), RATE);
        assert!(
            w.take_recovery_request(),
            "reconnect before the five-minute warning"
        );
        assert!(
            !w.take_recovery_request(),
            "one attempt per silent interval"
        );
        for _ in 0..2 {
            w.observe(&silence(30.0), RATE);
            assert!(w.take_recovery_request());
        }
        w.observe(&silence(30.0), RATE);
        assert!(!w.take_recovery_request(), "cap retries per capture");
        assert!(
            w.observe(&silence(180.0), RATE),
            "retries must not suppress the alarm"
        );
    }

    #[test]
    fn intermittent_sound_resets_the_reconnect_delay() {
        let mut w = SilenceWatch::new();
        w.observe(&[0.2], RATE);
        w.observe(&silence(29.0), RATE);
        w.observe(&[0.2], RATE);
        w.observe(&silence(29.0), RATE);
        assert!(!w.take_recovery_request());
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
        assert!(
            w.observe(&silence(11.0), RATE),
            "should trip past 30s of nothing"
        );
        assert!(
            !w.heard_audio(),
            "a never-audible capture is the permission fault"
        );
        // Once told, stay quiet — the user cannot be helped twice.
        assert!(!w.observe(&silence(600.0), RATE));
    }

    #[test]
    fn a_tap_that_dies_after_real_audio_is_reported_mid_capture() {
        // The S01E09 stub: 3.45 audible seconds, then digital zeros for the
        // remaining 24 minutes — and no alarm, because the first audible
        // sample used to disarm the watch forever.
        let mut w = SilenceWatch::new();
        assert!(!w.observe(&[0.2, -0.3], RATE));
        assert!(w.heard_audio());
        assert!(
            !w.observe(&silence(299.0), RATE),
            "under five minutes is content"
        );
        assert!(
            w.observe(&silence(2.0), RATE),
            "five unbroken minutes is a dead tap"
        );
        assert!(
            w.heard_audio(),
            "the caller must pick the went-silent fault"
        );
        // Still at most one report per capture.
        assert!(!w.observe(&silence(600.0), RATE));
    }

    #[test]
    fn quiet_scenes_and_gaps_do_not_trip_the_mid_capture_watch() {
        let mut w = SilenceWatch::new();
        assert!(!w.observe(&[0.2], RATE));
        // Four minutes of silence, then dialogue again — a long quiet scene.
        assert!(!w.observe(&silence(240.0), RATE));
        assert!(!w.observe(&[0.1, -0.1], RATE));
        // The audible samples reset the run: another four minutes is fine too.
        assert!(!w.observe(&silence(240.0), RATE));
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
