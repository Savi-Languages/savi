use super::*;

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
