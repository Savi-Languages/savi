use super::*;

/// Adapts a hub focus to the capture engine's `CaptureSource` seam: `start`
/// focuses (synchronously — the zero-delay guarantee), `stop` unfocuses,
/// `poll_chunk` drains the focused stream. The engine and its tests are
/// untouched by the hub's existence.
pub struct HubCaptureSource {
    pub(super) hub: Arc<TapHub>,
    pub(super) prefixes: &'static [&'static str],
    pub(super) handle: Option<FocusHandle>,
}

impl HubCaptureSource {
    pub fn new(hub: Arc<TapHub>, prefixes: &'static [&'static str]) -> Self {
        Self {
            hub,
            prefixes,
            handle: None,
        }
    }
}

impl CaptureSource for HubCaptureSource {
    fn name(&self) -> &'static str {
        "tap-hub-focus"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        if self.handle.is_none() {
            self.handle = Some(self.hub.focus(self.prefixes)?);
        }
        Ok(())
    }

    fn stop(&mut self) {
        self.handle = None; // Drop → unfocus → ambient resumes
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        self.handle.as_ref()?.try_chunk()
    }

    fn recover(&mut self) -> Result<bool, CaptureError> {
        let Some(handle) = &self.handle else {
            return Ok(false);
        };
        let result = self.hub.recover_focus();
        // Discard audio queued before the rebuild. The engine re-anchors the
        // next segment, so old samples cannot acquire its new timestamp.
        for _ in 0..CHANNEL_CAP {
            if handle.try_chunk().is_none() {
                break;
            }
        }
        result
    }
}
