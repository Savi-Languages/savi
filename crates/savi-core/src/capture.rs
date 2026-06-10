use crate::event::now_ms;

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "macos")]
pub use macos::CoreAudioTapSource;

/// A chunk of captured system audio, attributed to a source app when the
/// platform supports per-app capture.
pub struct AudioChunk {
    pub samples: Vec<f32>,
    pub sample_rate_hz: u32,
    pub source_app: Option<String>,
    pub captured_at_ms: i64,
}

#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    #[error("capture unavailable: {0}")]
    Unavailable(String),
}

/// The per-OS seam. Implemented: macOS Core Audio process tap (14.4+,
/// [`macos::CoreAudioTapSource`]). Still to come: Windows WASAPI loopback,
/// Linux PipeWire monitor.
pub trait CaptureSource: Send {
    fn name(&self) -> &'static str;
    fn start(&mut self) -> Result<(), CaptureError>;
    fn stop(&mut self);
    /// Returns `None` when no chunk is currently available.
    fn poll_chunk(&mut self) -> Option<AudioChunk>;
}

/// Emits a fixed number of silent chunks. Stands in for a real adapter in
/// tests and pipeline development.
pub struct FakeCaptureSource {
    remaining: u32,
    running: bool,
}

impl FakeCaptureSource {
    pub fn new(chunks: u32) -> Self {
        Self {
            remaining: chunks,
            running: false,
        }
    }
}

impl CaptureSource for FakeCaptureSource {
    fn name(&self) -> &'static str {
        "fake"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        self.running = true;
        Ok(())
    }

    fn stop(&mut self) {
        self.running = false;
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        if !self.running || self.remaining == 0 {
            return None;
        }
        self.remaining -= 1;
        Some(AudioChunk {
            samples: vec![0.0; 1600],
            sample_rate_hz: 16_000,
            source_app: Some("fake-app".into()),
            captured_at_ms: now_ms(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fake_capture_lifecycle() {
        let mut src = FakeCaptureSource::new(2);
        assert!(src.poll_chunk().is_none(), "no chunks before start");

        src.start().unwrap();
        let first = src.poll_chunk().expect("first chunk");
        assert_eq!(first.sample_rate_hz, 16_000);
        assert!(src.poll_chunk().is_some(), "second chunk");
        assert!(src.poll_chunk().is_none(), "exhausted after two chunks");

        let mut src = FakeCaptureSource::new(1);
        src.start().unwrap();
        src.stop();
        assert!(src.poll_chunk().is_none(), "no chunks after stop");
    }
}
