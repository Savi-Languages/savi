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

/// Process-identity prefixes of browsers whose audio the per-process tap
/// records — BOTH platforms' spellings in one list (see the module docs).
///
/// Prefix matching (not equality) is load-bearing on macOS: Chromium renders
/// audio in a utility subprocess (`com.google.Chrome.helper`), WebKit in
/// `com.apple.WebKit.GPU` — the audio-emitting process is rarely the browser
/// bundle itself. On Windows those helpers keep the browser's own filename
/// (`chrome.exe --type=audio`), so the entries there are whole filenames and
/// the `.exe` is deliberate: `msedge` alone would also swallow
/// `msedgewebview2.exe`, which is a WebView2 host — very possibly OURS — and
/// not a browser anybody watches a film in.
pub const BROWSER_BUNDLE_PREFIXES: &[&str] = &[
    // macOS bundle ids
    "com.google.chrome",
    "org.chromium.chromium",
    "com.microsoft.edgemac",
    "com.brave.browser",
    "com.vivaldi.vivaldi",
    "org.mozilla.firefox",
    "com.apple.safari",
    "com.apple.webkit",
    // Windows executables
    "chrome.exe",
    "chromium.exe",
    "msedge.exe",
    "brave.exe",
    "vivaldi.exe",
    "firefox.exe",
];

/// Narrow the allowlist by the extension's `browser` hint (capture/start).
/// Unknown or absent hints keep the full list — tapping a second browser's
/// audio beats tapping nothing when the hint is wrong. Each arm carries both
/// platforms' spellings; the one that cannot occur on the running OS simply
/// never matches.
pub fn browser_prefixes(hint: Option<&str>) -> &'static [&'static str] {
    match hint.map(str::to_ascii_lowercase).as_deref() {
        Some("chrome") => &["com.google.chrome", "chrome.exe"],
        Some("chromium") => &["org.chromium.chromium", "chromium.exe"],
        Some("edge") => &["com.microsoft.edgemac", "msedge.exe"],
        Some("brave") => &["com.brave.browser", "brave.exe"],
        Some("vivaldi") => &["com.vivaldi.vivaldi", "vivaldi.exe"],
        Some("firefox") => &["org.mozilla.firefox", "firefox.exe"],
        // Safari is macOS-only, so this arm has no Windows spelling to add.
        Some("safari") => &["com.apple.safari", "com.apple.webkit"],
        _ => BROWSER_BUNDLE_PREFIXES,
    }
}

/// Case-insensitive process-identity prefix match against an allowlist.
pub fn matches_browser_bundle(bundle_id: &str, prefixes: &[&str]) -> bool {
    let lower = bundle_id.to_ascii_lowercase();
    prefixes.iter().any(|prefix| lower.starts_with(prefix))
}

// ── Shared adapter plumbing (used by every platform module) ───────────────

/// Average interleaved `f32` frames down to mono, appending to `out`.
///
/// Mono halves every downstream cost and Whisper wants mono anyway, so both
/// adapters collapse channels at the edge — before the samples ever reach a
/// queue. Windows reaches the same place through [`decode_to_mono`], which
/// also has to widen integer PCM; macOS negotiates float and needs only this.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn downmix_interleaved(
    samples: &[f32],
    channels: usize,
    out: &mut Vec<f32>,
) {
    let channels = channels.max(1);
    for frame in samples.chunks_exact(channels) {
        out.push(frame.iter().sum::<f32>() / channels as f32);
    }
}

/// Average same-length planes (one channel each) down to mono, appending to
/// `out`. Truncates to the shortest plane. Only Core Audio delivers
/// non-interleaved buffer lists; WASAPI is always interleaved.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn downmix_planar(planes: &[Vec<f32>], out: &mut Vec<f32>) {
    let frames = planes.iter().map(Vec::len).min().unwrap_or(0);
    for i in 0..frames {
        let sum: f32 = planes.iter().map(|p| p[i]).sum();
        out.push(sum / planes.len() as f32);
    }
}

/// How a platform handed us its raw interleaved bytes.
///
/// macOS's tap format is negotiated as float32 and rejected otherwise, so
/// this exists for Windows, where the endpoint's shared-mode mix format is
/// whatever the driver says it is. Kept here (with the downmix) so the byte
/// arithmetic is exercised by the normal `cargo test` run on any machine —
/// getting it wrong produces noise, not a crash, which is exactly the sort of
/// bug that survives an untested platform module.
#[cfg(any(target_os = "windows", test))]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum SampleFormat {
    F32,
    I16,
    I32,
}

#[cfg(any(target_os = "windows", test))]
impl SampleFormat {
    pub(crate) fn bytes_per_sample(self) -> usize {
        match self {
            Self::F32 | Self::I32 => 4,
            Self::I16 => 2,
        }
    }
}

/// Decode an interleaved capture buffer to mono `f32` in [-1, 1], appending
/// to `out`. A trailing partial frame is dropped rather than guessed at.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn decode_to_mono(
    bytes: &[u8],
    format: SampleFormat,
    channels: usize,
    out: &mut Vec<f32>,
) {
    let channels = channels.max(1);
    let stride = format.bytes_per_sample() * channels;
    if stride == 0 {
        return;
    }
    for frame in bytes.chunks_exact(stride) {
        let mut sum = 0.0f32;
        for sample in frame.chunks_exact(format.bytes_per_sample()) {
            sum += match format {
                // Integer PCM is scaled by the format's full range, not by
                // i*::MAX: the negative rail is one step longer, and dividing
                // by MAX lets a full-scale negative sample exceed -1.0.
                SampleFormat::F32 => f32::from_le_bytes([
                    sample[0], sample[1], sample[2], sample[3],
                ]),
                SampleFormat::I16 => {
                    i16::from_le_bytes([sample[0], sample[1]]) as f32 / 32_768.0
                }
                SampleFormat::I32 => {
                    i32::from_le_bytes([
                        sample[0], sample[1], sample[2], sample[3],
                    ]) as f32
                        / 2_147_483_648.0
                }
            };
        }
        out.push(sum / channels as f32);
    }
}

/// Is `pid` `ancestor`, or a descendant of it?
///
/// The Windows answer to "is this audio ours?": a WebView2 host is a CHILD of
/// the app that embeds it, so the parent chain names the owner the way macOS's
/// responsible-process lookup does. Pure map walking, kept here so it is
/// tested everywhere; `parents` maps pid → parent pid.
///
/// The walk is depth-bounded and self-loop-guarded because the table is a
/// snapshot of a live system: pids get reused, and a recycled pid can make the
/// chain point back at itself.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn is_self_or_descendant(
    parents: &std::collections::HashMap<u32, u32>,
    pid: u32,
    ancestor: u32,
) -> bool {
    const MAX_DEPTH: usize = 32;
    let mut current = pid;
    for _ in 0..MAX_DEPTH {
        if current == ancestor {
            return true;
        }
        match parents.get(&current) {
            // 0 is the idle process: the root of every chain, never a parent
            // worth following.
            Some(&parent) if parent != 0 && parent != current => {
                current = parent
            }
            _ => return false,
        }
    }
    false
}

/// How much audio one [`AudioChunk`] carries, as a divisor of the sample
/// rate: 10 → ~100 ms. Every adapter emits at this granularity (the fake
/// source included), so the VAD downstream sees one cadence whatever the OS
/// hands up — Core Audio's 512-frame IO buffers, WASAPI's 10 ms packets.
const CHUNK_DIVISOR: usize = 10;

/// Buffers whatever a platform capture thread delivers, in whatever sizes it
/// delivers it, and hands out ~100 ms mono [`AudioChunk`]s.
///
/// Shared rather than reimplemented per adapter: this is the one place that
/// decides chunk granularity, and a platform quietly disagreeing about it
/// would change VAD behaviour on that OS alone.
pub(crate) struct ChunkAssembler {
    pending: Vec<f32>,
}

impl ChunkAssembler {
    pub(crate) fn new() -> Self {
        Self {
            pending: Vec::new(),
        }
    }

    /// Forget any part-built chunk. Called on stop so a restarted source
    /// never welds audio from two sessions together.
    pub(crate) fn clear(&mut self) {
        self.pending.clear();
    }

    /// Drain everything the capture thread has queued, then emit a chunk once
    /// ~100 ms is in hand.
    pub(crate) fn poll(
        &mut self,
        rx: &std::sync::mpsc::Receiver<Vec<f32>>,
        sample_rate_hz: u32,
        source_app: Option<&str>,
    ) -> Option<AudioChunk> {
        while let Ok(buf) = rx.try_recv() {
            self.pending.extend_from_slice(&buf);
        }
        let min_samples = (sample_rate_hz as usize / CHUNK_DIVISOR).max(1);
        if self.pending.len() < min_samples {
            return None;
        }
        Some(AudioChunk {
            samples: std::mem::take(&mut self.pending),
            sample_rate_hz,
            source_app: source_app.map(str::to_owned),
            captured_at_ms: now_ms(),
        })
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
    record_snippet_with_deadline(
        source,
        duration,
        duration * 2 + std::time::Duration::from_secs(2),
    )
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
                let target =
                    (duration.as_secs_f64() * sample_rate_hz as f64) as usize;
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
        let snippet =
            record_snippet(&mut src, Duration::from_millis(200)).unwrap();
        assert_eq!(snippet.sample_rate_hz, 16_000);
        assert_eq!(
            snippet.samples.len(),
            3200,
            "truncated to the requested duration"
        );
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
        assert_eq!(
            browser_prefixes(Some("chrome")),
            &["com.google.chrome", "chrome.exe"]
        );
        assert_eq!(
            browser_prefixes(Some("Chrome")),
            &["com.google.chrome", "chrome.exe"]
        );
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

    #[test]
    fn windows_executables_match_the_same_way_bundle_ids_do() {
        let all = BROWSER_BUNDLE_PREFIXES;
        assert!(matches_browser_bundle("chrome.exe", all));
        assert!(
            matches_browser_bundle("Chrome.exe", all),
            "case-insensitive"
        );
        assert!(matches_browser_bundle("msedge.exe", all));
        assert!(matches_browser_bundle("firefox.exe", all));
        assert!(!matches_browser_bundle("spotify.exe", all));
        assert!(!matches_browser_bundle("savi.exe", all));

        // THE reason every Windows entry spells out `.exe`: WebView2 is not a
        // browser, and on a Savi machine one of these is our own webview.
        // `msedge` as a prefix would have swallowed it.
        assert!(
            !matches_browser_bundle("msedgewebview2.exe", all),
            "WebView2 hosts must not be treated as browsers"
        );

        // Hints stay per-family across platforms.
        let edge = browser_prefixes(Some("edge"));
        assert!(matches_browser_bundle("msedge.exe", edge));
        assert!(!matches_browser_bundle("chrome.exe", edge));
        assert!(!matches_browser_bundle("msedgewebview2.exe", edge));
    }

    /// The two identity namespaces share one list, which is only safe while
    /// they cannot collide.
    #[test]
    fn the_two_identity_namespaces_do_not_overlap() {
        for prefix in BROWSER_BUNDLE_PREFIXES {
            let is_executable = prefix.ends_with(".exe");
            // Reverse-DNS: at least two dots (`com.google.chrome`).
            let is_bundle_id =
                !is_executable && prefix.matches('.').count() >= 2;
            assert!(
                is_executable ^ is_bundle_id,
                "{prefix} is neither clearly an executable name nor a bundle id"
            );
            assert_eq!(
                *prefix,
                prefix.to_ascii_lowercase(),
                "{prefix} must be lowercase — the matcher lowercases only its \
                     input"
            );
        }
    }

    #[test]
    fn chunk_assembler_emits_only_once_it_holds_a_full_chunk() {
        let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<f32>>(8);
        let mut asm = ChunkAssembler::new();
        assert!(asm.poll(&rx, 16_000, None).is_none(), "nothing queued yet");

        // 16 kHz → a chunk is 1600 samples. Deliver it in awkward pieces.
        tx.send(vec![0.5; 1000]).unwrap();
        assert!(asm.poll(&rx, 16_000, None).is_none(), "still short");
        tx.send(vec![0.5; 700]).unwrap();
        let chunk = asm.poll(&rx, 16_000, Some("chrome.exe")).expect("a chunk");
        assert_eq!(chunk.samples.len(), 1700, "carries everything buffered");
        assert_eq!(chunk.sample_rate_hz, 16_000);
        assert_eq!(chunk.source_app.as_deref(), Some("chrome.exe"));
        assert!(chunk.captured_at_ms > 0);

        assert!(asm.poll(&rx, 16_000, None).is_none(), "buffer was taken");
    }

    #[test]
    fn chunk_assembler_clear_drops_a_part_built_chunk() {
        let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<f32>>(8);
        let mut asm = ChunkAssembler::new();
        tx.send(vec![1.0; 1000]).unwrap();
        assert!(asm.poll(&rx, 16_000, None).is_none());
        asm.clear();
        tx.send(vec![1.0; 1000]).unwrap();
        // Without the clear this would be 2000 samples spanning a stop/start.
        assert!(
            asm.poll(&rx, 16_000, None).is_none(),
            "the first 1000 are gone"
        );
    }

    #[test]
    fn downmix_interleaved_stereo_averages_frames() {
        let mut out = Vec::new();
        downmix_interleaved(&[1.0, 0.0, 0.5, 0.5, -1.0, 1.0], 2, &mut out);
        assert_eq!(out, vec![0.5, 0.5, 0.0]);
    }

    #[test]
    fn downmix_interleaved_mono_passes_through() {
        let mut out = Vec::new();
        downmix_interleaved(&[0.1, 0.2, 0.3], 1, &mut out);
        assert_eq!(out, vec![0.1, 0.2, 0.3]);
    }

    #[test]
    fn downmix_interleaved_zero_channels_treated_as_mono() {
        let mut out = Vec::new();
        downmix_interleaved(&[0.25, 0.75], 0, &mut out);
        assert_eq!(out, vec![0.25, 0.75]);
    }

    #[test]
    fn downmix_interleaved_drops_a_partial_trailing_frame() {
        // `chunks_exact` is deliberate: half a frame is not a sample.
        let mut out = Vec::new();
        downmix_interleaved(&[1.0, 1.0, 1.0], 2, &mut out);
        assert_eq!(out, vec![1.0]);
    }

    #[test]
    fn downmix_planar_averages_and_truncates_to_shortest() {
        let mut out = Vec::new();
        downmix_planar(&[vec![1.0, 1.0, 1.0], vec![0.0, 0.5]], &mut out);
        assert_eq!(out, vec![0.5, 0.75]);
    }

    #[test]
    fn downmix_planar_empty_input_is_empty() {
        let mut out = Vec::new();
        downmix_planar(&[], &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn decode_f32_stereo_averages_to_mono() {
        let mut bytes = Vec::new();
        for s in [1.0f32, 0.0, 0.5, 0.5] {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        let mut out = Vec::new();
        decode_to_mono(&bytes, SampleFormat::F32, 2, &mut out);
        assert_eq!(out, vec![0.5, 0.5]);
    }

    #[test]
    fn decode_i16_scales_by_the_full_range_so_nothing_clips_past_minus_one() {
        let mut bytes = Vec::new();
        for s in [i16::MAX, i16::MIN, 0] {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        let mut out = Vec::new();
        decode_to_mono(&bytes, SampleFormat::I16, 1, &mut out);
        assert!((out[0] - 0.999_969_5).abs() < 1e-6, "got {}", out[0]);
        assert_eq!(out[1], -1.0, "the negative rail is exactly -1.0");
        assert_eq!(out[2], 0.0);
    }

    #[test]
    fn decode_i32_scales_to_the_same_range() {
        let mut bytes = Vec::new();
        for s in [i32::MIN, 0i32] {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        let mut out = Vec::new();
        decode_to_mono(&bytes, SampleFormat::I32, 1, &mut out);
        assert_eq!(out, vec![-1.0, 0.0]);
    }

    #[test]
    fn decode_drops_a_partial_trailing_frame_and_survives_junk_sizes() {
        // 3 floats of a stereo stream: one whole frame plus half of another.
        let mut bytes = Vec::new();
        for s in [1.0f32, 1.0, 1.0] {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        let mut out = Vec::new();
        decode_to_mono(&bytes, SampleFormat::F32, 2, &mut out);
        assert_eq!(out, vec![1.0]);

        out.clear();
        decode_to_mono(&[], SampleFormat::F32, 2, &mut out);
        assert!(out.is_empty());

        // Zero channels is nonsense the driver should never report; treat it
        // as mono rather than dividing by zero.
        out.clear();
        decode_to_mono(&1.0f32.to_le_bytes(), SampleFormat::F32, 0, &mut out);
        assert_eq!(out, vec![1.0]);
    }

    #[test]
    fn descendant_walk_finds_a_webview_child_and_stops_at_a_stranger() {
        let parents: std::collections::HashMap<u32, u32> =
            [(100, 1), (200, 100), (300, 200), (400, 1)]
                .into_iter()
                .collect();

        assert!(
            is_self_or_descendant(&parents, 100, 100),
            "a process is its own"
        );
        assert!(is_self_or_descendant(&parents, 200, 100), "direct child");
        assert!(is_self_or_descendant(&parents, 300, 100), "grandchild");
        assert!(
            !is_self_or_descendant(&parents, 400, 100),
            "sibling subtree"
        );
        assert!(
            !is_self_or_descendant(&parents, 100, 200),
            "child is not the parent"
        );
        assert!(!is_self_or_descendant(&parents, 999, 100), "unknown pid");
    }

    #[test]
    fn descendant_walk_terminates_on_a_recycled_pid_loop() {
        // A pid-reuse artefact: two processes each recorded as the other's
        // parent. Without the depth bound this walk never returns.
        let parents: std::collections::HashMap<u32, u32> =
            [(10, 20), (20, 10), (30, 30)].into_iter().collect();
        assert!(!is_self_or_descendant(&parents, 10, 999));
        assert!(!is_self_or_descendant(&parents, 30, 999), "self-parent");
        assert!(
            is_self_or_descendant(&parents, 20, 10),
            "a real link still resolves"
        );
    }
}
