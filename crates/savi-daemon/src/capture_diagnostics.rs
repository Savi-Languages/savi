use std::sync::Arc;

use serde::Serialize;

/// Whether per-event capture diagnostics are on.
///
/// The daemon has no log levels — 60-odd `eprintln!`s, all unconditional — and
/// adding a logging framework to gate one line would be a large change for a
/// small problem. This is the smallest thing that separates the two kinds of
/// line the capture path emits: the once-per-capture bookends (tap armed, what
/// it attached to, what was stored) are always worth having, while the
/// per-segment line is what you want while proving audio works at all and
/// noise once it does.
///
/// Read once and cached: this is consulted inside the segment loop.
pub fn verbose_logging() -> bool {
    static VERBOSE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *VERBOSE.get_or_init(|| {
        verbose_from_env(std::env::var("SAVI_VERBOSE").ok().as_deref())
    })
}

/// The parsing half, split out because [`verbose_logging`] caches in a
/// `OnceLock` and a process can therefore only ever observe one value.
pub(crate) fn verbose_from_env(value: Option<&str>) -> bool {
    match value.map(str::trim) {
        None | Some("") => false,
        Some(v) => {
            !v.eq_ignore_ascii_case("0") && !v.eq_ignore_ascii_case("false")
        }
    }
}

/// A capture failure the user has to know about, phrased for them rather than
/// for a log.
///
/// These are the failures that cost recording and cannot be retried into
/// existence: the disk filled, the library directory went away. A capture that
/// hits one goes on *looking* like it is recording — the extension shows
/// "recording", the tap keeps running — while every sample is discarded. The
/// founder lost an episode to exactly that, and the only trace was one stderr
/// line per audio chunk in a terminal nobody was watching.
#[derive(Debug, Clone, PartialEq)]
pub struct CaptureFault {
    /// Machine code for the analytics event, e.g. `disk_full`. The title and
    /// detail are for the person: they are prose, they name episodes and
    /// paths, and they get reworded. This is the part that can be counted
    /// across users and must never carry either (hard constraint #2).
    pub code: String,
    /// One line, dialog-title length.
    pub title: String,
    /// What happened, and what it cost.
    pub detail: String,
}

/// Announces a [`CaptureFault`] to the user. The desktop shell shows a native
/// error dialog and bounces the dock icon.
pub type FaultSink = Arc<dyn Fn(CaptureFault) + Send + Sync>;

/// A suspicious-but-not-fatal capture diagnostic: something completed, and its
/// result looks wrong enough that it must be VISIBLE — in the console and in
/// the analytics stream — without interrupting anyone with a dialog. Born from
/// the 42 KB "episode": a 24-minute watch condensed to 3.45 seconds and
/// shipped, and the number that proved it (`keptDurationMs: 3450`) was sitting
/// unread in a response nobody logged.
///
/// `message` is for humans and may name the episode; the webview logs it via
/// `console.error` only. `code` + `properties` are what reach analytics —
/// codes and numbers, never titles (hard constraint #2; see
/// packages/ui/src/lib/analytics.ts).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureWarning {
    /// Machine code for the analytics event, e.g. `condense_suspicious`.
    pub code: String,
    /// The human console line.
    pub message: String,
    /// Identifier-free numbers for the analytics event.
    pub properties: serde_json::Value,
}

/// Relays a [`CaptureWarning`] toward the analytics stream (the desktop shell
/// forwards it to the webview as a Tauri event).
pub type WarnSink = Arc<dyn Fn(CaptureWarning) + Send + Sync>;

/// Classify a tap failure into a countable code.
///
/// `CaptureError`'s text is for a person and carries device names and paths;
/// these are the buckets worth counting across users. `other` is deliberate —
/// a growing `other` is the signal to add a bucket, whereas free text would
/// just be unqueryable.
/// `CaptureError` has one variant carrying free text, so the buckets have to
/// come from the message — the same shape as the UI's `clipFailureReason`.
/// `other` is deliberate: a growing `other` is the signal to add a bucket,
/// where free text would simply be unqueryable.
pub(crate) fn capture_error_code(message: &str) -> &'static str {
    let m = message.to_ascii_lowercase();
    if m.contains("14.4") || m.contains("no tap on this os") {
        "unsupported_os"
    } else if m.contains("no default output device") {
        "no_output_device"
    } else if m.contains("did not start within")
        || m.contains("stopped before it started")
    {
        "timeout"
    } else if m.contains("catapdescription") || m.contains("core audio") {
        "core_audio"
    } else if m.contains("audio engine") {
        "audio_engine"
    } else {
        "other"
    }
}

/// A routine capture-lifecycle fact, for counting rather than for reading.
///
/// The capture path narrates itself to stderr — armed, opening segments,
/// stored. For anyone who launches Savi by double-clicking it, stderr goes
/// nowhere, so the questions the product most needs answered in aggregate ("do
/// captures actually produce episodes? how often does one record nothing?")
/// had no data behind them at all: only WARNINGS had a path to analytics.
///
/// Unlike a [`CaptureWarning`] this carries no human line, because nothing is
/// wrong and no console needs it. `properties` is **codes and numbers** —
/// never an episode title, a library id, or a path. The stderr line for the
/// same moment deliberately DOES name the episode, which is exactly why the
/// two are separate payloads: forwarding the log line verbatim is the obvious
/// implementation and the one that leaks.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureEvent {
    /// The analytics event name, e.g. `capture_stored`.
    pub code: String,
    /// Identifier-free properties.
    pub properties: serde_json::Value,
}

/// Relays a [`CaptureEvent`] toward analytics (the desktop shell forwards it
/// to the webview as a Tauri event, which hands it to PostHog).
pub type EventSink = Arc<dyn Fn(CaptureEvent) + Send + Sync>;
