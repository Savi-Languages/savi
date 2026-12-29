//! Level-1 system-audio capture: the per-OS seam and everything shared above
//! it.
//!
//! Two platforms implement [`CaptureSource`] for real:
//!
//! - **macOS** ([`macos`]) — Core Audio process taps, 14.4+.
//! - **Windows** ([`windows`]) — WASAPI loopback; per-process loopback needs
//!   Windows 10 build 20348+ (Windows 11), the whole-endpoint mixdown works
//!   everywhere.
//!
//! Everything above the seam is shared: the hub, the chunk assembly, the
//! downmix, the browser matching. Only the two platform modules know an OS
//! API, and they are the only files that should ever need a third sibling.
//!
//! ## Process identity
//!
//! `bundle_id` throughout this module means "what this OS calls the process
//! that emitted the audio", lowercased by the matcher before comparison:
//!
//! | Platform | Identity            | Example                 |
//! |----------|---------------------|-------------------------|
//! | macOS    | bundle id           | `com.google.Chrome.helper` |
//! | Windows  | executable filename | `chrome.exe`            |
//!
//! The name is historical (macOS came first) and kept because it is threaded
//! through the hub, the ambient engine and their tests. The two namespaces
//! cannot collide — a bundle id never ends in `.exe` — so the allowlists
//! below simply carry both spellings and one matcher serves both platforms.

mod attribution;
mod fake;
mod pcm;
mod snippet;

#[cfg(any(target_os = "windows", test))]
pub(crate) use attribution::is_self_or_descendant;
pub use attribution::{
    browser_prefixes, matches_browser_bundle, BROWSER_BUNDLE_PREFIXES,
};
pub use fake::FakeCaptureSource;
pub(crate) use pcm::ChunkAssembler;
#[cfg(any(target_os = "windows", test))]
pub(crate) use pcm::{decode_to_mono, SampleFormat};
#[cfg(any(target_os = "macos", test))]
pub(crate) use pcm::{downmix_interleaved, downmix_planar};
pub use snippet::{record_snippet, record_snippet_with_deadline, Snippet};

use savi_core::event::now_ms;

pub mod hub;

#[cfg(target_os = "macos")]
pub mod macos;

#[cfg(target_os = "macos")]
pub use macos::CoreAudioTapSource;

#[cfg(target_os = "windows")]
pub mod windows;

#[cfg(target_os = "windows")]
pub use self::windows::WasapiLoopbackSource;

/// The whole-system mixdown source for this OS, under one name so callers
/// (the desktop shell's capture test) stay platform-free. Absent on platforms
/// with no adapter — reference it behind `#[cfg(feature/target)]` or through
/// [`system_source`].
#[cfg(target_os = "macos")]
pub type SystemAudioSource = macos::CoreAudioTapSource;

#[cfg(target_os = "windows")]
pub type SystemAudioSource = self::windows::WasapiLoopbackSource;

/// The whole-system mixdown source, or `Unavailable` on an OS without an
/// adapter. The one place a caller needs no `cfg` at all.
pub fn system_source() -> Result<Box<dyn CaptureSource>, CaptureError> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        Ok(Box::new(SystemAudioSource::new()))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err(CaptureError::Unavailable(
            "system-audio capture is not implemented on this OS".into(),
        ))
    }
}

/// Who an audio-emitting process belongs to.
///
/// A process identity does NOT answer this. Every WKWebView host shares the
/// same `com.apple.WebKit.GPU` helper bundle id — a normal desktop runs three
/// or four at once — so Savi's own webview audio (the reviewer's TTS, the
/// re-listen player) is indistinguishable by name from Safari's; on Windows
/// every WebView2 host is an `msedgewebview2.exe`, with the same problem.
/// Both platforms do know the answer, by different routes: macOS names a
/// *responsible process* for each XPC helper (also how TCC attributes
/// permissions), Windows parents each helper to the app that spawned it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ProcessOwner {
    /// Responsible-parented to us: our own webview, whatever it calls itself.
    SelfApp,
    /// Owned by some other app.
    Other,
    /// The platform could not say. Callers must treat this as "might be ours".
    Unknown,
}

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
/// [`macos::CoreAudioTapSource`]) and Windows WASAPI loopback
/// ([`windows::WasapiLoopbackSource`]). Still to come: Linux PipeWire monitor.
pub trait CaptureSource: Send {
    fn name(&self) -> &'static str;
    fn start(&mut self) -> Result<(), CaptureError>;
    fn stop(&mut self);
    /// Returns `None` when no chunk is currently available.
    fn poll_chunk(&mut self) -> Option<AudioChunk>;
    /// Rebuild a previously audible source after sustained silence. Returns
    /// false when unsupported. The caller must re-anchor its media segment.
    fn recover(&mut self) -> Result<bool, CaptureError> {
        Ok(false)
    }
}

// ── Browser process matching (SV-18 desktop audio capture) ───────────────

#[cfg(test)]
mod tests;
