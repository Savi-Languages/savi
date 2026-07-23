use savi_core::event::now_ms;

pub mod hub;

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "macos")]
pub use macos::CoreAudioTapSource;
#[cfg(target_os = "macos")]
pub use macos::ProcessTapSource;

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

// ── Browser process matching (SV-18 desktop audio capture) ───────────────

/// Bundle-id prefixes of browsers whose audio the per-process tap records.
/// Prefix matching (not equality) is load-bearing: Chromium renders audio in
/// a utility subprocess (`com.google.Chrome.helper`), WebKit in
/// `com.apple.WebKit.GPU` — the audio-emitting process is rarely the browser
/// bundle itself.
pub const BROWSER_BUNDLE_PREFIXES: &[&str] = &[
    "com.google.chrome",
    "org.chromium.chromium",
    "com.microsoft.edgemac",
    "com.brave.browser",
    "com.vivaldi.vivaldi",
    "org.mozilla.firefox",
    "com.apple.safari",
    "com.apple.webkit",
];

/// Narrow the allowlist by the extension's `browser` hint (capture/start).
/// Unknown or absent hints keep the full list — tapping a second browser's
/// audio beats tapping nothing when the hint is wrong.
pub fn browser_prefixes(hint: Option<&str>) -> &'static [&'static str] {
    match hint.map(str::to_ascii_lowercase).as_deref() {
        Some("chrome") => &["com.google.chrome"],
        Some("chromium") => &["org.chromium.chromium"],
        Some("edge") => &["com.microsoft.edgemac"],
        Some("brave") => &["com.brave.browser"],
        Some("vivaldi") => &["com.vivaldi.vivaldi"],
        Some("firefox") => &["org.mozilla.firefox"],
        Some("safari") => &["com.apple.safari", "com.apple.webkit"],
        _ => BROWSER_BUNDLE_PREFIXES,
    }
}

/// Case-insensitive bundle-id prefix match against an allowlist.
pub fn matches_browser_bundle(bundle_id: &str, prefixes: &[&str]) -> bool {
    let lower = bundle_id.to_ascii_lowercase();
    prefixes.iter().any(|prefix| lower.starts_with(prefix))
}

/// The capture engine's browser-audio source: a per-process Core Audio tap on
/// macOS, `Unavailable` on other platforms (WASAPI/PipeWire still to come).
pub fn browser_tap_source(hint: Option<&str>) -> Box<dyn CaptureSource> {
    #[cfg(target_os = "macos")]
    {
        Box::new(macos::ProcessTapSource::browsers(hint))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = hint;
        Box::new(UnavailableSource)
    }
}

/// Stands in on platforms without a system-audio adapter.
#[cfg(not(target_os = "macos"))]
pub struct UnavailableSource;

#[cfg(not(target_os = "macos"))]
impl CaptureSource for UnavailableSource {
    fn name(&self) -> &'static str {
        "unavailable"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        Err(CaptureError::Unavailable(
            "system-audio capture is not implemented on this OS".into(),
        ))
    }

    fn stop(&mut self) {}

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        None
    }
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

/// A short audio snippet held in memory for immediate local use (e.g. the
/// desktop capture-test panel). Raw audio is never persisted or synced —
/// hard product constraint — so there is deliberately no save/serialize
/// support here.
pub struct Snippet {
    pub samples: Vec<f32>,
    pub sample_rate_hz: u32,
}

/// Drive `source` until ~`duration` of audio is collected, then stop it.
/// Deadline defaults to `2 × duration + 2 s` to absorb startup latency.
pub fn record_snippet(
    source: &mut dyn CaptureSource,
    duration: std::time::Duration,
) -> Result<Snippet, CaptureError> {
    record_snippet_with_deadline(source, duration, duration * 2 + std::time::Duration::from_secs(2))
}

/// As [`record_snippet`], with an explicit wall-clock deadline. Returns
/// whatever was captured when the deadline hits (possibly shorter than
/// `duration`), or `Unavailable` if no audio arrived at all.
pub fn record_snippet_with_deadline(
    source: &mut dyn CaptureSource,
    duration: std::time::Duration,
    deadline: std::time::Duration,
) -> Result<Snippet, CaptureError> {
    source.start()?;
    let deadline = std::time::Instant::now() + deadline;
    let mut samples: Vec<f32> = Vec::new();
    let mut sample_rate_hz = 0u32;
    loop {
        match source.poll_chunk() {
            Some(chunk) => {
                sample_rate_hz = chunk.sample_rate_hz;
                samples.extend_from_slice(&chunk.samples);
                let target = (duration.as_secs_f64() * sample_rate_hz as f64) as usize;
                if target > 0 && samples.len() >= target {
                    samples.truncate(target);
                    break;
                }
            }
            None => std::thread::sleep(std::time::Duration::from_millis(20)),
        }
        if std::time::Instant::now() >= deadline {
            break;
        }
    }
    source.stop();
    if samples.is_empty() || sample_rate_hz == 0 {
        return Err(CaptureError::Unavailable(
            "no audio arrived before the recording deadline".into(),
        ));
    }
    Ok(Snippet {
        samples,
        sample_rate_hz,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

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

    #[test]
    fn record_snippet_collects_exactly_the_target_duration() {
        // Fake source offers 3 × 1600 samples @ 16 kHz = 0.3 s; ask for 0.2 s.
        let mut src = FakeCaptureSource::new(3);
        let snippet = record_snippet(&mut src, Duration::from_millis(200)).unwrap();
        assert_eq!(snippet.sample_rate_hz, 16_000);
        assert_eq!(snippet.samples.len(), 3200, "truncated to the requested duration");
    }

    #[test]
    fn record_snippet_returns_partial_capture_at_deadline() {
        // Only 0.1 s is available but 1 s is requested: deadline wins.
        let mut src = FakeCaptureSource::new(1);
        let snippet = record_snippet_with_deadline(
            &mut src,
            Duration::from_secs(1),
            Duration::from_millis(50),
        )
        .unwrap();
        assert_eq!(snippet.samples.len(), 1600);
    }

    #[test]
    fn record_snippet_errors_when_no_audio_arrives() {
        let mut src = FakeCaptureSource::new(0);
        let err = record_snippet_with_deadline(
            &mut src,
            Duration::from_secs(1),
            Duration::from_millis(50),
        );
        assert!(err.is_err(), "empty capture should be an error");
    }

    #[test]
    fn browser_bundle_matching_covers_helper_subprocesses() {
        let all = BROWSER_BUNDLE_PREFIXES;
        assert!(matches_browser_bundle("com.google.Chrome", all));
        assert!(matches_browser_bundle("com.google.Chrome.helper", all));
        assert!(matches_browser_bundle("com.apple.WebKit.GPU", all));
        assert!(matches_browser_bundle("ORG.MOZILLA.FIREFOX", all));
        assert!(!matches_browser_bundle("com.spotify.client", all));
        assert!(!matches_browser_bundle("", all));
    }

    #[test]
    fn browser_hint_narrows_the_family_and_unknown_hints_keep_everything() {
        assert_eq!(browser_prefixes(Some("chrome")), &["com.google.chrome"]);
        assert_eq!(browser_prefixes(Some("Chrome")), &["com.google.chrome"]);
        assert_eq!(
            browser_prefixes(Some("safari")),
            &["com.apple.safari", "com.apple.webkit"]
        );
        assert_eq!(browser_prefixes(Some("netscape")), BROWSER_BUNDLE_PREFIXES);
        assert_eq!(browser_prefixes(None), BROWSER_BUNDLE_PREFIXES);

        // A Chrome hint must not match Spotify but must match the helper.
        let chrome = browser_prefixes(Some("chrome"));
        assert!(matches_browser_bundle("com.google.Chrome.helper", chrome));
        assert!(!matches_browser_bundle("com.brave.Browser", chrome));
    }
}
