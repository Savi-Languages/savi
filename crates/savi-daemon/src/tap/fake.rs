use super::*;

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
