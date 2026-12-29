use super::*;

use crate::tap::AudioChunk;

/// Emits a 100-sample chunk on every poll, forever — deterministic
/// stand-in for the tap in slicing tests.
pub(crate) struct EndlessSource {
    pub(crate) running: bool,
}

impl CaptureSource for EndlessSource {
    fn name(&self) -> &'static str {
        "endless"
    }
    fn start(&mut self) -> Result<(), CaptureError> {
        self.running = true;
        Ok(())
    }
    fn stop(&mut self) {
        self.running = false;
    }
    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        if !self.running {
            return None;
        }
        Some(AudioChunk {
            samples: vec![0.25; 100],
            sample_rate_hz: 16_000,
            source_app: Some("com.google.Chrome.helper".into()),
            captured_at_ms: 0,
        })
    }
}

/// Emits well-formed chunks of DIGITAL SILENCE, forever — a Core Audio tap
/// created without the system-audio recording permission. It does not fail;
/// it succeeds and hands back zeros, which is what made this failure mode
/// invisible until an episode was already lost.
struct SilentSource {
    running: bool,
}

impl CaptureSource for SilentSource {
    fn name(&self) -> &'static str {
        "silent"
    }
    fn start(&mut self) -> Result<(), CaptureError> {
        self.running = true;
        Ok(())
    }
    fn stop(&mut self) {
        self.running = false;
    }
    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        if !self.running {
            return None;
        }
        // A full second per poll, so the 30s grace is reached promptly.
        Some(AudioChunk {
            samples: vec![0.0; 16_000],
            sample_rate_hz: 16_000,
            source_app: Some("com.google.Chrome.helper".into()),
            captured_at_ms: 0,
        })
    }
}

/// A source whose start() always fails — an OS with no adapter, a macOS
/// older than 14.4, a Windows older than build 20348, or a denied
/// permission. All of them arrive here as the same `Unavailable`.
struct DeadSource;

impl CaptureSource for DeadSource {
    fn name(&self) -> &'static str {
        "dead"
    }
    fn start(&mut self) -> Result<(), CaptureError> {
        Err(CaptureError::Unavailable("nope".into()))
    }
    fn stop(&mut self) {}
    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        None
    }
}

fn wait_for<F: Fn() -> bool>(what: &str, cond: F) {
    // Generous: under a cold-build test run the engine thread can be
    // starved for whole seconds.
    let deadline = Instant::now() + Duration::from_secs(15);
    while !cond() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

mod faults;
mod leases;
mod segments;
mod watchdog;
mod wav;
mod wire;
