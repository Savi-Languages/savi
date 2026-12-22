//! Savi daemon: the always-on HTTP server the Tauri shell embeds.
//!
//! Topology: binds **loopback only** (127.0.0.1) — its clients are the desktop
//! webview and the browser extension on the same machine. (It bound the LAN
//! interface pre-restructure so a phone could stream re-listen audio directly;
//! phone audio now arrives via the cloud instead.) Serves episode media,
//! receives capture/events, runs ingest (condense) and Anki import off the
//! request thread. `serve()` still takes the bind address + optional TLS from
//! the caller, so tests and dev binaries choose their own.
//!
//! Auth: every route accepts either the shared LAN token — as
//! `Authorization: Bearer <token>` or `?token=<token>` (the `<audio>`
//! element cannot set headers; ONLY the LAN token may ride the query, a JWT
//! there would leak into logs/history) — or the pinned owner's Supabase JWT
//! as the bearer, once the desktop webview has provisioned trust via
//! `POST /v2/auth/trust` (see `auth_jwt`). Loopback is not a trust boundary:
//! any local process — and, via CSRF, any website the user visits — can hit
//! these routes, and they serve personal audio and accept writes; a
//! credential is not optional.

// Level-1 + serving + dictionary modules, absorbed from savi-core in the strip.
pub mod ambient;
pub mod anki;
pub mod anki_client;
pub use savi_study::annotate;
pub mod auth_jwt;
pub mod capture;
pub mod capture_audio;
pub use savi_study::card;
pub mod condense;
pub use savi_study::dict;
mod enrichment;
pub mod episode_store;
mod fmp4_index;
mod index_migration;
pub use savi_study::kanji;
mod library_sources;
pub mod outbox;
pub mod proc;
pub mod reading_tools;
pub mod recap;
mod review_prompt;
pub mod silence_watch;
pub mod stats;
pub mod store;
pub mod synthesis;
pub mod tap;
mod target_mining;
pub mod transcribe;
pub mod youtube;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};
use serde::{Deserialize, Serialize};
use tower::ServiceExt;
use tower_http::services::ServeFile;

use crate::annotate::{annotate_line, AnnotatedToken};
use crate::condense::Sidecar;
use crate::outbox::EventOwner;
use crate::store::EventStore;
use crate::synthesis::{synthesize, EpisodeSynthesis, SynthesisEntry};
use savi_core::analyzer::{Analyzer, AnalyzerRegistry};
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::vocab::{Bucket, BucketReport};

/// Daemon configuration. The Tauri shell loads this from its config file;
/// tests construct it directly.
#[derive(Debug, Clone, Deserialize)]
pub struct ServerConfig {
    /// Directory holding `<id>.m4a` + `<id>.sidecar.json` pairs.
    pub library_dir: PathBuf,
    pub db_path: PathBuf,
    /// Shared bearer token. Required — there is no unauthenticated mode.
    pub token: String,
    /// Default language when a sidecar has none (e.g. "ja").
    #[serde(default = "default_lang")]
    pub default_lang: String,
    /// AnkiConnect endpoint.
    #[serde(default = "default_anki_url")]
    pub anki_url: String,
    /// The cloud AI proxy base URL (SV-16). Segment/explain/mine relay the
    /// caller's Supabase JWT here for LLM completions — the daemon holds no
    /// key. Defaults to the production domain; a dev build points it at a local
    /// cloud.
    #[serde(default = "default_cloud_url")]
    pub cloud_url: String,
    /// GGML whisper model for ambient transcription. None (or a missing file,
    /// or a build without the `whisper` feature) cleanly disables the ambient
    /// pipeline — capture recording is unaffected.
    #[serde(default)]
    pub whisper_model: Option<PathBuf>,
    /// The STARTING set of languages ambient capture may record, lowercase.
    ///
    /// Defaults to every language savi can analyze EXCEPT English. An analyzer
    /// exists for English so that English system audio counts as English word
    /// exposure — defensible in principle, but in practice it means every
    /// meeting, podcast and video near the machine gets transcribed into rows
    /// the language selector then hides. Neither builder is studying English,
    /// so the default excludes it.
    ///
    /// Deliberately NOT `[default_lang]`: that field is the fallback for
    /// untagged sidecars and can easily be stale (an install set up for
    /// Japanese while its owner studies Spanish), and silently dropping the
    /// language somebody IS learning would be far worse than keeping one they
    /// are not.
    ///
    /// Since 0.47.0 this is only the *seed*. The live set is
    /// [`AppState::ambient_langs`], which the desktop webview narrows to the
    /// language the user is actually studying via
    /// `POST /v2/config/ambient-langs` — the daemon holds no cloud credential
    /// and cannot read `targetLanguage` itself. Keeping this default
    /// permissive is what makes a missed push harmless.
    #[serde(default = "default_ambient_langs")]
    pub ambient_langs: Vec<String>,
}

pub(crate) fn default_ambient_langs() -> Vec<String> {
    vec!["es".into(), "ja".into(), "fr".into(), "de".into()]
}

/// The same default, for embedders building a `ServerConfig` by hand.
pub fn default_ambient_langs_public() -> Vec<String> {
    default_ambient_langs()
}

fn default_lang() -> String {
    "ja".into()
}

fn default_anki_url() -> String {
    "http://127.0.0.1:8765".into()
}

fn default_cloud_url() -> String {
    "https://savi.tianxiaocao.com".into()
}

/// Builds the capture-audio source for a browser hint. Injected so route
/// tests can substitute scripted sources for the real Core Audio tap.
pub type TapFactory =
    Box<dyn Fn(Option<&str>) -> Box<dyn tap::CaptureSource> + Send + Sync>;

pub struct AppState {
    pub store: Mutex<EventStore>,
    pub outbox: outbox::OutboxSession,
    /// Per-language analyzers (Level-2 lemmatization), built lazily on first
    /// use so a non-Japanese user never loads the Japanese dictionary.
    pub analyzers: AnalyzerRegistry,
    pub config: ServerConfig,
    /// Languages ambient capture may record, live.
    ///
    /// Seeded from `config.ambient_langs` and narrowed at runtime by
    /// `POST /v2/config/ambient-langs`, which the desktop webview calls with
    /// the language the user is actually studying. The daemon holds no cloud
    /// credential, so it cannot look that up itself — the client has to push
    /// it, exactly as it pushes JWKS to `POST /v2/auth/trust`.
    ///
    /// In-memory only, like trust: the daemon shares the app's process
    /// lifetime and the webview re-pushes on every boot. If the push never
    /// arrives (daemon running before sign-in, webview closed), the permissive
    /// config default stands — keeping a language the user is not studying is
    /// far cheaper than silently dropping the one they are.
    pub ambient_langs: std::sync::RwLock<Vec<String>>,
    /// Account-JWT trust (JWKS + pinned owner), provisioned by the desktop
    /// webview via `POST /v2/auth/trust`. Empty until provisioned — the LAN
    /// token is then the only accepted credential.
    pub trust: auth_jwt::TrustState,
    /// SV-18 daemon-side audio recording: slices the browser tap into
    /// media-time wav segments during capture sessions.
    pub audio_engine: capture_audio::AudioEngine,
    pub tap_factory: TapFactory,
    /// The single owner of system-audio taps: ambient per-process capture
    /// normally, browser-focused during capture sessions.
    pub tap_hub: Arc<tap::hub::TapHub>,
    /// Epoch ms until which a browser is presumed to be actively watching, so
    /// ambient capture must not also record it.
    ///
    /// Watched lines arrive steadily from the extension for as long as
    /// somebody is watching, which makes them a heartbeat without needing a
    /// new endpoint or a new message. See `note_browser_activity`.
    pub browser_busy_until_ms: std::sync::atomic::AtomicI64,
    /// Epoch ms until which SAVI ITSELF is presumed to be making sound, so
    /// ambient must record nothing at all. Set by `POST /v2/ambient/self-audio`
    /// — see `note_self_audio`.
    pub self_audio_busy_until_ms: std::sync::atomic::AtomicI64,
    /// Where a capture that CANNOT WRITE gets announced. Installed by the
    /// desktop shell (see [`AppState::set_fault_sink`]); unset in tests and in
    /// a headless daemon, where the message only reaches stderr.
    fault_sink: std::sync::OnceLock<FaultSink>,
    /// Where suspicious-but-not-fatal capture diagnostics go (see
    /// [`CaptureWarning`]). Installed by the desktop shell, which relays them
    /// to the webview for a console.error + an analytics event; unset in tests
    /// and headless, where stderr is the whole audience.
    warn_sink: std::sync::OnceLock<WarnSink>,
    /// Capture ids already warned about recording nothing while the user asked
    /// them to. `playback-state` is posted continuously while watching, and
    /// [`AppState::report_warning`] is deliberately un-rate-limited (its other
    /// callers fire once per finished capture), so without this one dead tap
    /// would bury every other diagnostic under an episode's worth of noise.
    audio_off_warned: Mutex<std::collections::HashSet<String>>,
    /// Where routine capture-lifecycle facts go (see [`CaptureEvent`]).
    ///
    /// An `Arc<OnceLock<_>>` rather than a plain field because the fault relay
    /// captures it in a closure at `set_fault_sink` time and reads it later —
    /// so the shell may install the two sinks in either order.
    event_sink: Arc<std::sync::OnceLock<EventSink>>,
}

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

/// A full disk fails EVERY write, and the tap delivers audio continuously — so
/// the raw fault rate is tens per second. One alert per this window; the rest
/// are the same news.
const FAULT_QUIET: std::time::Duration = std::time::Duration::from_secs(60);

/// How long one watched line vouches for the browser. Subtitle lines can be
/// many seconds apart (a quiet scene, a pause to look a word up), so this is
/// generous — over-suppressing ambient for a browser costs some Spotify-tab
/// listening time, while under-suppressing double-counts a whole show.
pub const BROWSER_BUSY_GRACE_MS: i64 = 90_000;

/// How long one "I am playing audio" report vouches for Savi itself.
///
/// Much tighter than [`BROWSER_BUSY_GRACE_MS`], because this hold suppresses
/// EVERY process rather than one app. The webview sends an explicit release
/// when the sound stops, so this deadline only matters when that release never
/// arrives (a crash, a killed tab); the keepalive refreshes it every ~5 s, so
/// the window tolerates a couple of missed pings without ever wedging ambient
/// off for longer than this.
pub const SELF_AUDIO_GRACE_MS: i64 = 15_000;

impl AppState {
    /// Whether ambient capture may record `lang` (already normalized to its
    /// base subtag).
    pub fn ambient_lang_allowed(&self, lang: &str) -> bool {
        self.ambient_langs.read().unwrap().iter().any(|l| l == lang)
    }

    /// Narrow (or widen) the ambient language set. Entries are trimmed and
    /// lowercased to their base subtag, so `["fr-CA"]` and `["FR"]` both mean
    /// French; empties are dropped.
    ///
    /// Returns the stored list. An input that normalizes to nothing is
    /// rejected by the caller rather than silently disabling ambient capture
    /// entirely — see `post_config_ambient_langs`.
    pub fn set_ambient_langs(&self, langs: &[String]) -> Vec<String> {
        let mut normalized: Vec<String> = Vec::new();
        for lang in langs {
            let base = normalize_lang(lang);
            if !base.is_empty() && !normalized.contains(&base) {
                normalized.push(base);
            }
        }
        *self.ambient_langs.write().unwrap() = normalized.clone();
        normalized
    }

    /// Mark the browser as actively watching. Called from the routes the
    /// extension hits while a show is playing.
    pub fn note_browser_activity(&self) {
        self.browser_busy_until_ms.store(
            savi_core::event::now_ms() + BROWSER_BUSY_GRACE_MS,
            std::sync::atomic::Ordering::Relaxed,
        );
    }

    /// Report whether Savi itself is making sound (the reviewer speaking a
    /// card, the re-listen player). `true` refreshes a short hold; `false`
    /// drops it immediately rather than waiting the hold out, so ambient
    /// resumes the moment the utterance ends.
    ///
    /// The webview has to tell us: Web Speech synthesis happens entirely
    /// inside the page and never touches the daemon or the network.
    /// Install the user-facing alert channel. Idempotent; first call wins.
    ///
    /// Rate-limits here rather than in the shell, so every producer gets the
    /// same protection and it can be tested without a UI: a full disk fails
    /// every write, so the unlimited rate is a dialog per audio chunk.
    pub fn set_fault_sink(&self, sink: FaultSink) {
        let last: Mutex<Option<std::time::Instant>> = Mutex::new(None);
        // Faults have TWO emitters — `report_fault` and the audio engine's own
        // `announce`, which holds a sink and never sees `AppState`. This
        // wrapper is the one place both converge, so the analytics event is
        // raised here: it then fires exactly when the user is told, and
        // inherits the same rate limit. A full disk fails every write, so an
        // unlimited version would be tens of events a second.
        let events = self.event_sink.clone();
        let limited: FaultSink = Arc::new(move |fault: CaptureFault| {
            {
                let mut last = last.lock().unwrap();
                if last.is_some_and(|t| t.elapsed() < FAULT_QUIET) {
                    return;
                }
                *last = Some(std::time::Instant::now());
            }
            if let Some(relay) = events.get() {
                // The CODE only. Title and detail name episodes and paths.
                relay(CaptureEvent {
                    code: "capture_fault".into(),
                    properties: serde_json::json!({ "reason": fault.code }),
                });
            }
            sink(fault);
        });
        self.audio_engine.set_fault_sink(limited.clone());
        let _ = self.fault_sink.set(limited);
    }

    /// Announce a capture fault. Always logged; shown to the user only when a
    /// shell has installed a sink.
    pub fn report_fault(&self, fault: CaptureFault) {
        eprintln!("savi: CAPTURE FAULT — {}: {}", fault.title, fault.detail);
        if let Some(sink) = self.fault_sink.get() {
            sink(fault);
        }
    }

    /// Install the diagnostics relay (see [`CaptureWarning`]). Idempotent;
    /// first call wins. No rate limiting: warnings fire per finished capture,
    /// not per audio chunk.
    pub fn set_warn_sink(&self, sink: WarnSink) {
        let _ = self.warn_sink.set(sink);
    }

    /// True the FIRST time `capture_id` is seen recording nothing it was asked
    /// to record. Reset by a fresh `capture/start`, so a later session for the
    /// same episode is heard again.
    fn note_audio_off_once(&self, capture_id: &str) -> bool {
        self.audio_off_warned
            .lock()
            .unwrap()
            .insert(capture_id.to_string())
    }

    fn clear_audio_off_warning(&self, capture_id: &str) {
        self.audio_off_warned.lock().unwrap().remove(capture_id);
    }

    /// Install the analytics relay (see [`CaptureEvent`]). Idempotent; first
    /// call wins.
    pub fn set_event_sink(&self, sink: EventSink) {
        let _ = self.event_sink.set(sink);
    }

    /// Report a capture-lifecycle fact. A no-op when no shell has installed a
    /// sink — headless runs and tests report nothing, which is correct: there
    /// is no session to attribute it to.
    pub fn report_event(&self, event: CaptureEvent) {
        if let Some(sink) = self.event_sink.get() {
            sink(event);
        }
    }

    /// Announce a capture warning. Always logged; relayed toward analytics
    /// only when a shell has installed a sink.
    pub fn report_warning(&self, warning: CaptureWarning) {
        eprintln!(
            "savi: CAPTURE WARNING [{}] — {}",
            warning.code, warning.message
        );
        if let Some(sink) = self.warn_sink.get() {
            sink(warning);
        }
    }

    pub fn note_self_audio(&self, playing: bool) {
        let until = if playing {
            savi_core::event::now_ms() + SELF_AUDIO_GRACE_MS
        } else {
            0
        };
        self.self_audio_busy_until_ms
            .store(until, std::sync::atomic::Ordering::Relaxed);
    }

    /// Whether ambient should ignore this process right now.
    ///
    /// Four exclusions, all closing double-counts the founder asked about:
    ///
    /// - **Everything, while Savi itself is making sound.** The belt to the
    ///   ownership rule's suspenders: attribution is per-platform and may not
    ///   exist at all (Windows), so when we know our own audio is playing,
    ///   nothing is recorded rather than trusting the tap to tell ours apart.
    ///
    /// - **Savi itself, always** — by ownership first, bundle id second. The
    ///   reviewer speaks the target word aloud; the tap would hear it and
    ///   record an encounter for the very word being reviewed, plus an
    ///   `ambient` session overlapping the `flashcard` one. The app must not
    ///   hear itself and call it exposure.
    /// - **Webview audio we cannot attribute.** Only when the platform won't
    ///   name an owner — see the inline comment.
    /// - **A browser, while the extension is reporting watched lines.** That
    ///   path already records the show from subtitles — exactly, with real
    ///   timings — so transcribing the same audio produces a worse duplicate
    ///   of both the words and the time. Capture *recording* was already safe
    ///   (the hub switches to Focused mode), but watching WITHOUT recording is
    ///   the common case, since `saviCaptureEnabled` defaults false.
    pub fn ambient_should_skip(
        &self,
        bundle_id: &str,
        owner: tap::ProcessOwner,
    ) -> bool {
        // Our own sound is out loud right now: record nothing, from anyone.
        // The tap hears whatever is in the room, and on a platform that cannot
        // name the process behind a stream, "ours" is not a decidable
        // question — so this rule does not ask it.
        let self_audio_until = self
            .self_audio_busy_until_ms
            .load(std::sync::atomic::Ordering::Relaxed);
        if savi_core::event::now_ms() < self_audio_until {
            return true;
        }
        // Ours by ownership, whatever the process calls itself. Savi's webview
        // audio (the reviewer's TTS, the re-listen player) comes from a
        // `com.apple.WebKit.GPU` XPC helper, so no bundle id will ever
        // identify it — the responsible process is what does.
        if owner == tap::ProcessOwner::SelfApp {
            return true;
        }
        let lower = bundle_id.to_ascii_lowercase();
        if SELF_PROCESS_PREFIXES.iter().any(|p| lower.starts_with(p)) {
            return true;
        }
        // Unattributable webview audio: every WKWebView host shares one bundle
        // id (and every WebView2 host one executable name), so without an
        // owner we cannot tell our own reviewer from Safari or Edge. Losing
        // another browser's ambient minutes is recoverable; grading the
        // reviewer's own voice as exposure of the word under review is not.
        if owner == tap::ProcessOwner::Unknown
            && WEBVIEW_HELPER_PREFIXES.iter().any(|p| lower.starts_with(p))
        {
            return true;
        }
        if tap::matches_browser_bundle(bundle_id, tap::BROWSER_BUNDLE_PREFIXES)
        {
            let until = self
                .browser_busy_until_ms
                .load(std::sync::atomic::Ordering::Relaxed);
            return savi_core::event::now_ms() < until;
        }
        false
    }
}

/// How Savi's own processes identify themselves, lowercased, per platform
/// (see `tap`'s module docs on the two identity namespaces):
///
/// - macOS: the Tauri identifier from
///   `apps/desktop/src-tauri/tauri.conf.json`, as a PREFIX so helper
///   processes (`dev.leoncao.savi.helper`) are covered too;
/// - Windows: the shipped executable, which is named after the `savi` package
///   in `apps/desktop/src-tauri/Cargo.toml`.
const SELF_PROCESS_PREFIXES: &[&str] = &["dev.leoncao.savi", "savi.exe"];

/// The embedded-webview helpers, lowercased. Any webview's audio — including
/// Savi's own — is emitted under one of these, so a name alone can never
/// settle whose it is:
///
/// - macOS: the WebKit XPC helpers (`com.apple.WebKit.GPU` et al.);
/// - Windows: the WebView2 host every Edge-based embedder spawns.
const WEBVIEW_HELPER_PREFIXES: &[&str] =
    &["com.apple.webkit", "msedgewebview2.exe"];

impl AppState {
    /// Production state: opens the store. Language analyzers and the embedded
    /// JMdict/kanji indexes load lazily on first use (per language), so a user
    /// who never studies Japanese never loads its ~50 MB dictionary.
    pub fn new(config: ServerConfig) -> Result<Arc<Self>, ApiError> {
        let store = EventStore::open(&config.db_path)
            .map_err(|e| ApiError::internal(format!("open store: {e}")))?;
        // Recover any in-flight captures orphaned by a previous daemon exit:
        // the first `global()` call scans `<library>/.capture/*/manifest.json`
        // and rebuilds the in-memory sessions. Touching it here (rather than
        // lazily on the first capture request) makes startup the recovery
        // point, so a resumed episode is ready before the extension reconnects.
        capture::CaptureManager::global(&config.library_dir);
        // Same recovery point for account trust: restore the last provisioning
        // from disk so a restarted daemon — in particular an external one the
        // app never re-provisions — resumes verifying the owner's JWT instead
        // of dropping every caller into `accountUnverified` (savi#30).
        let trust = auth_jwt::TrustState::persisted_at(
            config.library_dir.join(".trust.json"),
        );
        let tap_hub = tap::hub::TapHub::system();
        let factory_hub = tap_hub.clone();
        Ok(Arc::new(Self {
            store: Mutex::new(store),
            outbox: Default::default(),
            analyzers: AnalyzerRegistry::new(),
            // Seeded permissively from config; the webview narrows it to the
            // studied language once it can (`POST /v2/config/ambient-langs`).
            ambient_langs: std::sync::RwLock::new(config.ambient_langs.clone()),
            config,
            trust,
            audio_engine: capture_audio::AudioEngine::new(),
            // Capture sessions focus the hub on the browser family; the
            // focus/unfocus lifecycle rides the engine's start/stop of this
            // source, so the tap is live inside the capture/start request.
            tap_factory: Box::new(move |hint| {
                Box::new(tap::hub::HubCaptureSource::new(
                    factory_hub.clone(),
                    tap::browser_prefixes(hint),
                ))
            }),
            tap_hub,
            browser_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
            self_audio_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
            fault_sink: Default::default(),
            warn_sink: Default::default(),
            audio_off_warned: Default::default(),
            event_sink: Default::default(),
        }))
    }

    fn analyzer(&self, lang: &str) -> Result<Arc<dyn Analyzer>, ApiError> {
        self.analyzers.get(lang).ok_or_else(|| {
            ApiError::bad_request(format!(
                "no analyzer registered for language '{lang}'"
            ))
        })
    }

    fn read_library_root(&self, id: &str) -> PathBuf {
        library_sources::root_for(&self.config.library_dir, id)
    }
    fn read_sidecar_path(&self, id: &str) -> PathBuf {
        self.read_library_root(id)
            .join(format!("{id}.sidecar.json"))
    }
    fn read_audio_path(&self, id: &str) -> PathBuf {
        self.read_library_root(id).join(format!("{id}.m4a"))
    }

    fn sidecar_path(&self, id: &str) -> PathBuf {
        self.config.library_dir.join(format!("{id}.sidecar.json"))
    }

    fn audio_path(&self, id: &str) -> PathBuf {
        self.config.library_dir.join(format!("{id}.m4a"))
    }

    fn recap_audio_path(&self, id: &str) -> PathBuf {
        self.config.library_dir.join(format!("{id}.recap.m4a"))
    }

    fn load_sidecar(&self, id: &str) -> Result<Sidecar, ApiError> {
        if !valid_id(id) {
            return Err(ApiError::bad_request("invalid episode id"));
        }
        let raw = std::fs::read_to_string(self.read_sidecar_path(id)).map_err(
            |_| ApiError::not_found(format!("episode '{id}' not found")),
        )?;
        serde_json::from_str(&raw).map_err(|e| {
            ApiError::internal(format!("corrupt sidecar for '{id}': {e}"))
        })
    }

    fn episode_lang(&self, sidecar: &Sidecar) -> String {
        let raw = sidecar
            .lang
            .clone()
            .unwrap_or_else(|| self.config.default_lang.clone());
        normalize_lang(&raw)
    }
}

/// Episode ids are library-relative paths used as file stems. A valid id is
/// either a flat single component (`ep1` — ingest/legacy) or a one-level
/// subpath (`Show/Ep` — the per-show capture layout). Each component must be
/// non-empty, not `.`/`..`, free of backslashes, and not start with a dot;
/// at most one `/` is allowed (no `a/b/c`, no `/x`, no `x/`). This is the
/// traversal guard for every `library_dir.join(id)` path build.
fn valid_id(id: &str) -> bool {
    if id.is_empty() || id.contains('\\') {
        return false;
    }
    let components: Vec<&str> = id.split('/').collect();
    if components.is_empty() || components.len() > 2 {
        return false;
    }
    components.iter().all(|c| {
        !c.is_empty() && *c != "." && *c != ".." && !c.starts_with('.')
    })
}

/// Base language subtag for analyzer + word-event lookup: `ja-CC` → `ja`,
/// `es-419` → `es`. Streaming subtitle tracks report per-variant codes (CC,
/// region), but analyzers and word events are keyed by the base language, so
/// everything must collapse to it or buckets split and the analyzer is missed.
pub(crate) fn normalize_lang(lang: &str) -> String {
    lang.split(['-', '_'])
        .next()
        .unwrap_or(lang)
        .trim()
        .to_lowercase()
}

// ── Errors ───────────────────────────────────────────────────────────────
//
// The daemon's half of the repo-wide fault standard (CLAUDE.md → Errors): the
// same `component`/`code` pair the cloud sends, so a webview showing a daemon
// failure and one showing a cloud failure reach the learner identically.
//
// `code` is derived from the status when nobody sets one, which is what let
// all 119 existing call sites join without being touched. `.at()` is how a
// handler says something more useful than the status.

#[derive(Debug, thiserror::Error)]
#[error("{status}: {message}")]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub component: Option<String>,
    pub code: Option<String>,
}

impl ApiError {
    fn of(status: StatusCode, m: impl Into<String>) -> Self {
        Self {
            status,
            message: m.into(),
            component: None,
            code: None,
        }
    }
    fn bad_request(m: impl Into<String>) -> Self {
        Self::of(StatusCode::BAD_REQUEST, m)
    }
    fn not_found(m: impl Into<String>) -> Self {
        Self::of(StatusCode::NOT_FOUND, m)
    }
    fn conflict(m: impl Into<String>) -> Self {
        Self::of(StatusCode::CONFLICT, m)
    }
    fn internal(m: impl Into<String>) -> Self {
        Self::of(StatusCode::INTERNAL_SERVER_ERROR, m)
    }
    fn upstream(m: impl Into<String>) -> Self {
        Self::of(StatusCode::BAD_GATEWAY, m)
    }

    /// Name the component and the code.
    #[allow(dead_code)]
    pub fn at(
        mut self,
        component: impl Into<String>,
        code: impl Into<String>,
    ) -> Self {
        self.component = Some(component.into());
        self.code = Some(code.into());
        self
    }

    /// Never anonymous: an explicit code, or one derived from the status.
    pub fn code_or_default(&self) -> &str {
        if let Some(c) = self.code.as_deref() {
            return c;
        }
        match self.status {
            StatusCode::BAD_REQUEST => "bad_request",
            StatusCode::UNAUTHORIZED => "unauthorized",
            StatusCode::FORBIDDEN => "forbidden",
            StatusCode::NOT_FOUND => "not_found",
            StatusCode::CONFLICT => "conflict",
            StatusCode::PAYLOAD_TOO_LARGE => "too_large",
            StatusCode::NOT_IMPLEMENTED => "not_configured",
            StatusCode::BAD_GATEWAY => "upstream_failed",
            StatusCode::SERVICE_UNAVAILABLE => "unavailable",
            _ if self.status.is_server_error() => "internal",
            _ => "request_failed",
        }
    }

    pub fn component_or_default(&self) -> &str {
        self.component.as_deref().unwrap_or("daemon")
    }

    /// `error` is unchanged, so a webview that has never heard of the other
    /// two behaves exactly as it did.
    pub fn body(&self) -> serde_json::Value {
        serde_json::json!({
            "error": self.message,
            "component": self.component_or_default(),
            "code": self.code_or_default(),
        })
    }

    /// The daemon's stderr line. It MAY name an episode — that is the
    /// documented difference between this pipe and product analytics.
    pub fn log_line(&self) -> String {
        format!(
            "savi: {}/{} [{}] {}",
            self.component_or_default(),
            self.code_or_default(),
            self.status.as_u16(),
            self.message
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        // The one place every daemon error passes through on its way out. A
        // 4xx is the caller's mistake and would otherwise drown the rest, so
        // only our own failures are logged.
        if self.status.is_server_error() {
            eprintln!("{}", self.log_line());
        }
        let body = Json(self.body());
        (self.status, body).into_response()
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        ApiError::internal(format!("store: {e}"))
            .at("daemon.store", "store_failed")
    }
}

#[cfg(test)]
mod error_tests {
    use super::*;

    #[test]
    fn every_error_carries_a_code_even_when_nobody_set_one() {
        assert_eq!(ApiError::bad_request("x").code_or_default(), "bad_request");
        assert_eq!(ApiError::not_found("x").code_or_default(), "not_found");
        assert_eq!(ApiError::conflict("x").code_or_default(), "conflict");
        assert_eq!(ApiError::internal("x").code_or_default(), "internal");
        assert_eq!(
            ApiError::upstream("x").code_or_default(),
            "upstream_failed"
        );
    }

    #[test]
    fn the_body_names_the_component_and_the_code_beside_the_unchanged_error() {
        let b = ApiError::internal("disk on fire").body();
        assert_eq!(b["error"], "disk on fire");
        assert_eq!(b["component"], "daemon");
        assert_eq!(b["code"], "internal");

        let named = ApiError::upstream("ffmpeg died")
            .at("daemon.condense", "condense_failed");
        assert_eq!(named.body()["component"], "daemon.condense");
        assert_eq!(named.body()["code"], "condense_failed");
    }

    #[test]
    fn a_store_failure_names_the_store() {
        let e: ApiError = rusqlite::Error::QueryReturnedNoRows.into();
        assert_eq!(e.component_or_default(), "daemon.store");
        assert_eq!(e.code_or_default(), "store_failed");
    }

    #[test]
    fn the_log_line_names_component_code_status_and_message() {
        let e = ApiError::upstream("ffmpeg died")
            .at("daemon.condense", "condense_failed");
        let line = e.log_line();
        assert!(line.contains("daemon.condense/condense_failed"), "{line}");
        assert!(line.contains("502"), "{line}");
        assert!(line.contains("ffmpeg died"), "{line}");
    }
}

// ── Router ───────────────────────────────────────────────────────────────

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route(
            "/v2/health",
            get(|| async { Json(serde_json::json!({"ok": true})) }),
        )
        // Build identification: global semver + git SHA + build time. Behind
        // the same auth as everything else (loopback is not a trust boundary).
        .route(
            "/v2/info",
            get(|| async {
                Json(serde_json::json!({
                    "service": "savi-daemon",
                    "version": env!("CARGO_PKG_VERSION"),
                    "gitSha": env!("SAVI_GIT_SHA"),
                    "builtAt": env!("SAVI_BUILT_AT"),
                }))
            }),
        )
        .route("/v2/auth/trust", post(post_auth_trust))
        .route("/v2/config/ambient-langs", post(post_config_ambient_langs))
        .route("/v2/episodes", get(list_episodes))
        // DELETE is the audio-sync ack: the client confirmed the upload
        // (checksums matched in Drive), so every local artifact goes.
        .route("/v2/episodes/{id}", get(get_episode).delete(delete_episode))
        .route("/v2/episodes/{id}/lang", post(post_episode_lang))
        .route("/v2/episodes/{id}/audio", get(get_audio))
        .route("/v2/episodes/{id}/subtitles", get(get_subtitles))
        // Raw sidecar bytes (byte-exact for upload; the parsed
        // /v2/episodes/{id} re-serializes and would not match the sync-manifest
        // md5).
        .route("/v2/episodes/{id}/sidecar", get(get_sidecar_raw))
        .route(
            "/v2/episodes/{id}/sync-manifest",
            get(get_sync_manifest).delete(delete_synced_episode),
        )
        // Restore a Drive-synced episode back onto local disk (on disconnect),
        // so the library survives. Audio rides as base64 in a JSON body.
        .route(
            "/v2/episodes/{id}/restore",
            post(post_restore)
                .layer(axum::extract::DefaultBodyLimit::max(96 * 1024 * 1024)),
        )
        .route("/v2/episodes/{id}/synthesis", get(get_synthesis))
        .route("/v2/episodes/{id}/annotated", get(get_annotated))
        .route("/v2/episodes/{id}/recap", post(post_recap))
        .route("/v2/episodes/{id}/recap/audio", get(get_recap_audio))
        .route("/v2/ambient/self-audio", post(post_self_audio))
        .route("/v2/events/heard", post(post_heard))
        .route("/v2/events/watched", post(post_watched))
        .route("/v2/events/session", post(post_events_session))
        .route("/v2/events/flag", post(post_flag))
        .route("/v2/words/mark-known", post(post_mark_known))
        .route("/v2/outbox", get(get_outbox))
        .route("/v2/outbox/ack", post(post_outbox_ack))
        .route("/v2/dict/{lang}/{term}", get(get_dict))
        .route("/v2/kanji/{lang}/{term}", get(get_kanji))
        .route("/v2/tokenize", post(post_tokenize))
        .route("/v2/segment", post(post_segment))
        .route("/v2/explain", post(post_explain))
        .route("/v2/ingest", post(post_ingest))
        .route("/v2/ingest/youtube", post(post_ingest_youtube))
        .route("/v2/capture/start", post(post_capture_start))
        .route("/v2/capture/state", get(get_capture_state))
        .route(
            "/v2/capture/chunk",
            post(post_capture_chunk)
                .layer(axum::extract::DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        .route("/v2/capture/subtitles", post(post_capture_subtitles))
        .route(
            "/v2/capture/playback-state",
            post(post_capture_playback_state),
        )
        .route("/v2/capture/finish", post(post_capture_finish))
        .route("/v2/episode/transcript", post(post_episode_transcript))
        .route("/v2/episodes/{id}/takes", get(get_takes))
        // Merge a synced (cloud) deliverable back in as a take, so a partial
        // re-capture EXPANDS what the cloud already holds instead of replacing
        // it. Audio rides as base64 in a JSON body, like /restore.
        .route(
            "/v2/episodes/{id}/takes/import",
            post(post_take_import)
                .layer(axum::extract::DefaultBodyLimit::max(96 * 1024 * 1024)),
        )
        .route("/v2/episodes/{id}/takes/select", post(post_select_takes))
        .route("/v2/episodes/{id}/takes/{takeId}", delete(delete_take))
        .route(
            "/v2/episodes/{id}/takes/{takeId}/audio",
            get(get_take_audio),
        )
        .route("/v2/anki/decks", get(get_anki_decks))
        .route("/v2/anki/knowledge", get(get_anki_knowledge))
        .route("/v2/anki/import", post(post_anki_import))
        .route("/v2/anki/mine", post(post_anki_mine))
        .route("/v2/reading/tools", get(reading_tools::capabilities))
        .route(
            "/v2/reading/align",
            post(reading_tools::align)
                .layer(axum::extract::DefaultBodyLimit::max(96 * 1024 * 1024)),
        )
        .route(
            "/v2/reading/align/{id}",
            get(reading_tools::alignment_status),
        )
        .route(
            "/v2/reading/anki",
            post(reading_tools::anki)
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/v2/review/card", post(post_review_card))
        .route("/v2/targets/mine", post(target_mining::mine_target))
        .layer(middleware::from_fn_with_state(state.clone(), auth))
        .merge(fragment_router(state.clone()))
        .with_state(state)
}

/// The desktop webview's own origins: `tauri://localhost` (macOS, Linux),
/// `http(s)://tauri.localhost` (WebView2 on Windows), and the dev server
/// (`devUrl` in tauri.conf.json).
pub const WEBVIEW_ORIGINS: [&str; 4] = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
];

/// `POST /v2/audio/fragment`, with CORS for the desktop webview ONLY.
///
/// Every other route is reached through the Tauri HTTP plugin, which is
/// exempt from CORS. This one carries a whole episode in its body, and the
/// plugin sends a body to Rust as a JSON array of numbers — a 50 MB file
/// became a ~200 MB string and froze the webview while it was built — so the
/// webview calls it with its own fetch, which needs CORS.
///
/// Kept as narrow as that need: one route, the webview's own origins, POST
/// with `authorization` and `content-type`, no credentials mode (the bearer
/// is a header, not a cookie). CORS sits OUTSIDE auth, because a preflight
/// carries no token and would otherwise be refused before CORS could answer
/// it; the request itself still has to pass auth. CORS only decides which
/// pages may READ a response — it is not what protects this route, the token
/// is.
fn fragment_router(state: Arc<AppState>) -> Router<Arc<AppState>> {
    use tower_http::cors::{AllowOrigin, CorsLayer};
    let origins = WEBVIEW_ORIGINS.map(axum::http::HeaderValue::from_static);
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([axum::http::Method::POST])
        .allow_headers([
            axum::http::header::AUTHORIZATION,
            axum::http::header::CONTENT_TYPE,
        ]);
    Router::new()
        .route(
            "/v2/audio/fragment",
            post(post_audio_fragment)
                .layer(axum::extract::DefaultBodyLimit::max(96 * 1024 * 1024)),
        )
        .layer(middleware::from_fn_with_state(state, auth))
        .layer(cors)
}

/// Full app: authed API + (optionally) the player SPA served same-origin.
/// The static shell is deliberately UNauthenticated — it's just app code;
/// everything that matters (API, media) stays behind the token. Same-origin
/// serving also dissolves the player's CORS question entirely.
pub fn build_app(state: Arc<AppState>, static_dir: Option<PathBuf>) -> Router {
    let api = build_router(state);
    match static_dir {
        Some(dir) => {
            let index = dir.join("index.html");
            // .fallback (not .not_found_service): SPA route misses must serve
            // index.html with 200 — not_found_service would force a 404 status.
            let spa = tower_http::services::ServeDir::new(&dir)
                .fallback(ServeFile::new(index));
            api.fallback_service(spa)
        }
        None => api,
    }
}

/// Random shared token for first-run config.
pub fn generate_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// Bind and serve. TLS when cert/key paths are configured (mkcert-issued
/// for a stable mDNS hostname — see Runtime topology); plain HTTP
/// otherwise (dev / pre-cert M1 fallback).
pub async fn serve(
    state: Arc<AppState>,
    addr: std::net::SocketAddr,
    tls: Option<(PathBuf, PathBuf)>,
    static_dir: Option<PathBuf>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    start_ambient_if_configured(&state);
    // One-off per start: give old-format local audio its up-front index.
    index_migration::spawn(state.config.library_dir.clone());
    // Orphan sweep: a browser quit/crash mid-capture never sends finish; the
    // session would otherwise stay "capturing" (and its episode unsyncable)
    // until the daemon restarts. See ORPHAN_IDLE.
    {
        let state = state.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(ORPHAN_SWEEP_EVERY);
            tick.set_missed_tick_behavior(
                tokio::time::MissedTickBehavior::Delay,
            );
            loop {
                tick.tick().await;
                sweep_orphan_captures(&state, ORPHAN_IDLE).await;
            }
        });
    }
    let app = build_app(state, static_dir);
    match tls {
        Some((cert, key)) => {
            let config =
                axum_server::tls_rustls::RustlsConfig::from_pem_file(cert, key)
                    .await?;
            axum_server::bind_rustls(addr, config)
                .serve(app.into_make_service())
                .await?;
        }
        None => {
            axum_server::bind(addr)
                .serve(app.into_make_service())
                .await?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

/// How often to re-check for a model that isn't there yet. The shell may be
/// downloading it right now; a stat call every 15s costs nothing and the task
/// ends the moment it lands.
const MODEL_POLL_EVERY: std::time::Duration =
    std::time::Duration::from_secs(15);

/// Boot the ambient exposure pipeline when everything it needs exists: the
/// `whisper` feature, a readable model file, and a platform with taps. Any
/// missing piece disables it with one log line — capture recording is
/// unaffected either way. The always-on hub also means the system-audio TCC
/// prompt fires here, at daemon start, rather than at first capture.
///
/// A CONFIGURED-but-absent model is not a failure: the desktop shell fetches
/// it in the background on first run, so this waits rather than deciding
/// "off" forever at boot. The shell renames the finished file into place
/// atomically, so seeing the path at all means the download completed.
fn start_ambient_if_configured(state: &Arc<AppState>) {
    // Platforms with a real `tap` adapter. Elsewhere the hub is inert (its
    // enumerator returns nothing), so starting the pipeline would spin a
    // thread forever over an empty stream.
    if !cfg!(any(target_os = "macos", target_os = "windows")) {
        return;
    }
    let Some(model) = state.config.whisper_model.clone() else {
        eprintln!("savi: ambient exposure off (no whisper model configured)");
        return;
    };

    if model.exists() {
        start_ambient_with_model(state, &model);
        return;
    }

    eprintln!(
        "savi: ambient exposure waiting for a model at {}",
        model.display()
    );
    let state = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(MODEL_POLL_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if model.exists() {
                start_ambient_with_model(&state, &model);
                return;
            }
        }
    });
}

/// Start the pipeline against a model that is present on disk.
fn start_ambient_with_model(state: &Arc<AppState>, model: &std::path::Path) {
    #[cfg(feature = "whisper")]
    {
        let transcriber = match transcribe::WhisperTranscriber::new(model) {
            Ok(t) => Arc::new(t) as Arc<dyn transcribe::Transcriber>,
            Err(e) => {
                eprintln!("savi: ambient exposure off ({e})");
                return;
            }
        };
        let events = state.tap_hub.start_ambient();
        // Leaked deliberately: the pipeline lives for the daemon's lifetime.
        std::mem::forget(ambient::start_ambient_engine(
            state.clone(),
            transcriber,
            events,
        ));
        eprintln!("savi: ambient exposure ON (model {})", model.display());
    }
    #[cfg(not(feature = "whisper"))]
    {
        let _ = (state, model);
        eprintln!(
            "savi: ambient exposure off (built without the whisper feature)"
        );
    }
}

/// Auth middleware — the credential split: **capability** and **identity**
/// travel separately, so failing one never costs the other.
///
/// Capability ("may this caller talk to this daemon") — one of:
///
/// 1. **LAN token**: `Authorization: Bearer <token>` or `?token=<token>` (the
///    `<audio>` element can't set headers). The shell↔daemon provisioning
///    secret, and how `/v2/auth/trust` itself is called. ONLY the LAN token
///    may ride the query — a JWT in a URL would leak into logs/history.
/// 2. **Owner JWT as bearer**: the pinned owner's Supabase access token,
///    verified against the provisioned JWKS (see [`auth_jwt`]). The desktop
///    webview's path (it switches its bearer over after provisioning trust).
///    Fails closed until `/v2/auth/trust` has provisioned keys + owner.
///
/// Identity ("which cloud account owns this request") — the **`X-Savi-Account`
/// header**, carrying the caller's Supabase access token. It NEVER grants
/// access by itself; it only decides what [`OwnerJwt`] gets relayed to the
/// cloud AI proxy. A header that fails verification degrades to
/// [`AccountStatus::Mismatch`]/[`AccountStatus::Unverified`] — AI off with a
/// typed reason, every local endpoint unaffected — instead of the total 401
/// the old single-bearer scheme produced when identity and capability were the
/// same string.
/// The caller's relayable Supabase JWT, stashed by [`auth`] into request
/// extensions. Empty for a caller with no verified identity — AI features
/// then fall back, and [`AccountStatus`] says why. AI handlers read it via
/// `Extension<OwnerJwt>` and forward it to the cloud AI proxy (SV-16); the
/// daemon holds no cloud key.
#[derive(Clone)]
pub struct OwnerJwt(pub String);

/// What the request's account identity amounted to, stashed by [`auth`]
/// alongside [`OwnerJwt`]. AI handlers turn the non-`Verified` states into the
/// typed `unavailable` reason in their responses — the honest version of what
/// used to be a silent `None` (the 17-hour "provider busy" outage was exactly
/// this state with no way to see it).
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum AccountStatus {
    /// No account credential accompanied the request (a LAN-only caller).
    Absent,
    /// A credential verified as the pinned owner; [`OwnerJwt`] is non-empty.
    Verified,
    /// `X-Savi-Account` carried a valid session for a DIFFERENT account —
    /// the caller should sign into the same account as this machine's app.
    Mismatch,
    /// `X-Savi-Account` was present but unverifiable: expired token, trust
    /// not provisioned yet (desktop app not signed in since daemon start), or
    /// malformed. "Sign into the same account" would be wrong advice here.
    Unverified,
}

impl AccountStatus {
    /// The typed `unavailable` reason AI endpoints report for this status,
    /// `None` when AI is actually available. Values are part of the extension
    /// contract (see asbplayer `SaviAiUnavailable`).
    fn unavailable_reason(self) -> Option<&'static str> {
        match self {
            AccountStatus::Verified => None,
            AccountStatus::Absent => Some("noAccount"),
            AccountStatus::Mismatch => Some("accountMismatch"),
            AccountStatus::Unverified => Some("accountUnverified"),
        }
    }
}

async fn auth(
    State(state): State<Arc<AppState>>,
    Query(q): Query<TokenQuery>,
    mut req: Request,
    next: Next,
) -> Response {
    let expected = state.config.token.as_str();
    // Own the headers up front so the immutable borrows end before we insert
    // the extensions below.
    let bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_string);
    let account_header = req
        .headers()
        .get("x-savi-account")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let lan_ok = bearer.as_deref() == Some(expected)
        || q.token.as_deref() == Some(expected);
    // A bearer that verifies as the pinned owner's Supabase JWT both grants
    // access and IS the identity (the desktop webview path).
    let bearer_owner = bearer
        .as_deref()
        .and_then(|b| state.trust.verified_subject(b).ok())
        .zip(bearer);

    if !lan_ok && bearer_owner.is_none() {
        return ApiError {
            status: StatusCode::UNAUTHORIZED,
            message: "missing or wrong token".into(),
            component: None,
            code: None,
        }
        .into_response();
    }

    let mut owner = EventOwner::default();
    let (owner_jwt, account) = if let Some((sub, jwt)) = bearer_owner {
        owner = state.outbox.producer(&sub);
        (jwt, AccountStatus::Verified)
    } else if let Some(header_jwt) = account_header {
        match state.trust.verified_subject(&header_jwt) {
            Ok(sub) => {
                match state.outbox.extension_producer(&sub) {
                    Ok(scoped) => owner = scoped,
                    Err(error)
                        if matches!(
                            req.uri().path(),
                            "/v2/events/watched" | "/v2/events/session"
                        ) =>
                    {
                        state
                            .outbox
                            .wait_for_cloud_base(
                                std::time::Duration::from_secs(20),
                            )
                            .await;
                        if state
                            .trust
                            .verified_subject(&header_jwt)
                            .ok()
                            .as_deref()
                            != Some(sub.as_str())
                        {
                            return ApiError::conflict("Sign-in changed")
                                .into_response();
                        }
                        match state.outbox.extension_producer(&sub) {
                            Ok(scoped) if scoped.0.is_some() => owner = scoped,
                            Ok(_) => {
                                return ApiError::conflict("Sign-in changed")
                                    .into_response()
                            }
                            Err(_) => return error.into_response(),
                        }
                    }
                    Err(_) => {}
                }
                state.trust.log_recovered();
                (header_jwt, AccountStatus::Verified)
            }
            Err(why) => {
                state.trust.log_rejection(&why);
                let status = match why {
                    auth_jwt::VerifyError::WrongAccount => {
                        AccountStatus::Mismatch
                    }
                    auth_jwt::VerifyError::Other(_) => {
                        AccountStatus::Unverified
                    }
                };
                (String::new(), status)
            }
        }
    } else {
        (String::new(), AccountStatus::Absent)
    };

    // Keep the webview queue intact until a signed-in playback write
    // can be assigned. LAN-only clients retain local playback support.
    if !lan_ok
        && owner.0.is_none()
        && state.outbox.embedded()
        && matches!(req.uri().path(), "/v2/events/heard" | "/v2/events/flag")
    {
        return ApiError::conflict("Waiting for daemon sign-in")
            .into_response();
    }
    req.extensions_mut().insert(OwnerJwt(owner_jwt));
    req.extensions_mut().insert(account);
    req.extensions_mut().insert(owner);
    next.run(req).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrustBody {
    /// The project JWKS document, exactly as served at
    /// `<supabase>/auth/v1/.well-known/jwks.json`.
    jwks: serde_json::Value,
    /// The signed-in user's `sub` (Supabase user id) to pin as the owner.
    owner_sub: String,
}

/// Provision account-JWT trust. The daemon performs no outbound I/O, so the
/// desktop webview fetches the Supabase JWKS and posts it here (with the
/// signed-in user's sub) on every app boot + auth change — which is also how
/// rotated signing keys arrive. Persisted to `<library>/.trust.json` and
/// restored on boot (savi#30), so a restarted daemon the app never
/// re-provisions keeps verifying the owner; until the first call ever, the
/// LAN token is the only accepted credential.
async fn post_auth_trust(
    State(state): State<Arc<AppState>>,
    Json(body): Json<TrustBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let keys = state.outbox.provision(&body.owner_sub, || {
        state
            .trust
            .install(&body.jwks, &body.owner_sub)
            .map_err(ApiError::bad_request)
    })?;
    Ok(Json(serde_json::json!({ "ok": true, "keys": keys })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AmbientLangsBody {
    /// The languages ambient capture may record, as BCP-47 codes. Normalized
    /// to base subtags daemon-side, so `["fr-CA"]` and `["FR"]` both mean `fr`.
    langs: Vec<String>,
}

/// Scope ambient capture to the language(s) the user is actually studying.
///
/// The target language lives in the cloud (`targetLanguage` in the settings
/// KV) and the daemon holds no cloud credential, so — exactly like
/// `POST /v2/auth/trust` — the desktop webview reads it and pushes it here, on
/// boot and whenever it changes.
///
/// In-memory only. If this is never called (daemon running before sign-in, no
/// webview open), the permissive `ambient_langs` config default stands, which
/// is the deliberate failure direction: recording a language the user is not
/// studying costs some rows the language selector hides, while dropping the
/// one they ARE studying loses data that cannot be recovered.
///
/// An empty (or all-blank) list is rejected rather than applied: "record
/// nothing" is not a language scope, it is ambient capture turned off, and
/// silently doing that from a client bug would look exactly like the tap
/// having broken.
async fn post_config_ambient_langs(
    State(state): State<Arc<AppState>>,
    Json(body): Json<AmbientLangsBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.langs.iter().all(|l| normalize_lang(l).is_empty()) {
        return Err(ApiError::bad_request(
            "langs must contain at least one non-empty language code",
        ));
    }
    let langs = state.set_ambient_langs(&body.langs);
    Ok(Json(serde_json::json!({ "ok": true, "langs": langs })))
}

// ── Episodes ─────────────────────────────────────────────────────────────

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSummary {
    pub id: String,
    pub title: Option<String>,
    pub lang: Option<String>,
    pub line_count: usize,
    pub duration_ms: i64,
    /// Number of captures (takes) folded into this episode. 1 for
    /// legacy/ingested episodes with no take store; >1 means the takes
    /// dashboard has choices to offer.
    pub take_count: usize,
    /// The durable capture identity (`null` for legacy/ingested episodes with
    /// no take store). The library `id` is a recyclable path; this is stable
    /// per real-world episode, so the client dedups local vs Drive episodes on
    /// it instead of on the path (a reclaimed path must not hide a distinct
    /// synced episode).
    pub capture_id: Option<String>,
    /// The show name VERBATIM as captured ("Go! Live Your Way") — the id's
    /// folder component is its sanitized shadow. `null` for legacy/ingested
    /// episodes; clients fall back to the id folder for display.
    pub show: Option<String>,
    /// The show's STABLE platform id ("netflix:80209013"). Display names
    /// drift with the profile's UI language; clients group the library by
    /// this, falling back to the (sanitized) show folder where absent.
    pub show_id: Option<String>,
    /// When this episode's deliverable was last written, from the sidecar's
    /// mtime (`null` if unreadable). The library had NO timestamp at all
    /// before SV-22, so "newest first" was impossible.
    ///
    /// Deliberately the sidecar mtime rather than the newest take's
    /// `created_at_ms`: takes live in separate per-take files, so reading them
    /// would turn one listing into an extra file read per take. The rebuild
    /// time tracks capture recency closely enough to sort by.
    pub created_at_ms: Option<i64>,
}

async fn list_episodes(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let mut episodes = Vec::new();
    for library in &library_sources::roots(&state.config.library_dir) {
        // takeCount + captureId per deliverable path, scanned once from the
        // stores.
        let counts = episode_store::store_index(library);
        let entries = match std::fs::read_dir(library) {
            Ok(entries) => entries,
            Err(e) if library == &state.config.library_dir => {
                return Err(ApiError::internal(format!("library dir: {e}")))
            }
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            // Skip the daemon's own dot-dirs (`.capture` in-flight working
            // dirs, `.episodes` take stores) — they hold no deliverable
            // sidecars.
            if name.starts_with('.') {
                continue;
            }
            if let Some(stem) = name.strip_suffix(".sidecar.json") {
                // Flat legacy episode: `<library>/<id>.sidecar.json`.
                push_episode(
                    &state,
                    library,
                    stem.to_string(),
                    &counts,
                    &mut episodes,
                );
            } else if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                // Per-show folder: `<library>/<show>/<ep>.sidecar.json` (one
                // level deep only — captures live exactly one folder under the
                // root).
                let Ok(inner) = std::fs::read_dir(entry.path()) else {
                    continue;
                };
                for sub in inner.flatten() {
                    let sub_name =
                        sub.file_name().to_string_lossy().to_string();
                    let Some(stem) = sub_name.strip_suffix(".sidecar.json")
                    else {
                        continue;
                    };
                    push_episode(
                        &state,
                        library,
                        format!("{name}/{stem}"),
                        &counts,
                        &mut episodes,
                    );
                }
            }
        }
    }
    episodes.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(Json(serde_json::json!({ "episodes": episodes })))
}

/// Load `id`'s sidecar and append its summary; silently skip ids that don't
/// pass `valid_id` or whose sidecar is missing/corrupt (keeps a bad file from
/// breaking the whole listing).
fn push_episode(
    state: &AppState,
    library: &std::path::Path,
    id: String,
    stores: &std::collections::HashMap<String, episode_store::StoreMeta>,
    episodes: &mut Vec<EpisodeSummary>,
) {
    if !valid_id(&id)
        || episodes.iter().any(|e| e.id == id)
        || state.read_library_root(&id) != library
    {
        return;
    }
    let path = library.join(format!("{id}.sidecar.json"));
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return;
    };
    let Ok(sidecar) = serde_json::from_str::<Sidecar>(&raw) else {
        return;
    };
    // No store entry → legacy/ingested single-file episode → one take, no id.
    let meta = stores.get(&id);
    let take_count = meta.map(|m| m.take_count).unwrap_or(1).max(1);
    let capture_id = meta.map(|m| m.capture_id.clone());
    // Show identity: the store is authoritative; a store-less episode (e.g.
    // restored from cloud sync after its takes were deleted) falls back to
    // what `rebuild_deliverable` stamped into its sidecar, so it still groups
    // with its show after a display-name change.
    let show = meta
        .and_then(|m| m.show.clone())
        .or_else(|| sidecar.show.clone());
    let show_id = meta
        .and_then(|m| m.show_id.clone())
        .or_else(|| sidecar.show_id.clone());
    let created_at_ms = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64);
    episodes.push(EpisodeSummary {
        title: sidecar.title.clone(),
        lang: sidecar.lang.clone(),
        line_count: sidecar.lines.len(),
        duration_ms: sidecar.lines.last().map(|l| l.end_ms).unwrap_or(0),
        take_count,
        capture_id,
        show,
        show_id,
        created_at_ms,
        id,
    });
}

async fn get_episode(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Sidecar>, ApiError> {
    Ok(Json(state.load_sidecar(&id)?))
}

#[derive(serde::Deserialize)]
struct EpisodeLangBody {
    lang: String,
}

/// `POST /v2/episodes/{id}/lang` — set an episode's language, durably.
///
/// Captures whose subtitle language is unknown (sideloaded subs) store
/// `lang: null`; the client tags those with the app's current language mode.
/// Written to BOTH the sidecar (what list/report reads) and the capture's
/// `.episodes/<captureId>/episode.json` (what a take-rebuild regenerates the
/// sidecar from) — a sidecar-only edit is silently undone by the next rebuild.
async fn post_episode_lang(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(body): Json<EpisodeLangBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let lang = body.lang.trim().to_lowercase();
    if lang.is_empty()
        || lang.len() > 8
        || !lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err(ApiError::bad_request("invalid lang"));
    }

    tokio::task::spawn_blocking(move || {
        with_recording_writer(
            &state.config.library_dir,
            &id,
            owner.as_deref(),
            |_| {
                // Sidecar — via serde_json::Value to preserve fields this build
                // ignores.
                let sidecar_path = state.sidecar_path(&id);
                let raw =
                    std::fs::read_to_string(&sidecar_path).map_err(|_| {
                        ApiError::not_found(format!("episode '{id}' not found"))
                    })?;
                let mut sidecar: serde_json::Value = serde_json::from_str(&raw)
                    .map_err(|e| {
                        ApiError::internal(format!("sidecar parse: {e}"))
                    })?;
                sidecar["lang"] = serde_json::Value::String(lang.clone());
                std::fs::write(
                    &sidecar_path,
                    serde_json::to_string_pretty(&sidecar).unwrap(),
                )
                .map_err(|e| {
                    ApiError::internal(format!("sidecar write: {e}"))
                })?;

                // The capture metadata (if this episode came from a capture):
                // match on libraryId so future take-rebuilds regenerate the
                // sidecar WITH the lang.
                let captures_dir = state.config.library_dir.join(".episodes");
                if let Ok(entries) = std::fs::read_dir(&captures_dir) {
                    for entry in entries.flatten() {
                        let meta_path = entry.path().join("episode.json");
                        let Ok(meta_raw) = std::fs::read_to_string(&meta_path)
                        else {
                            continue;
                        };
                        let Ok(mut meta) = serde_json::from_str::<
                            serde_json::Value,
                        >(&meta_raw) else {
                            continue;
                        };
                        if meta["libraryId"].as_str() == Some(id.as_str()) {
                            meta["lang"] =
                                serde_json::Value::String(lang.clone());
                            let _ = std::fs::write(
                                &meta_path,
                                serde_json::to_string_pretty(&meta).unwrap(),
                            );
                        }
                    }
                }

                Ok(Json(serde_json::json!({ "ok": true, "lang": lang })))
            },
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("episode language task: {e}")))?
}

/// Serve `.m4a` audio as **`audio/mp4`** — the registered MIME type for AAC in
/// an MP4 container. ServeFile's extension-based guess yields the nonstandard
/// `audio/m4a`, which WebKit/AVFoundation rejects outright: the desktop
/// webview's `<audio>` failed with NotSupportedError, because the audio URLs
/// carry no file extension (`/v2/episodes/{id}/audio?token=…`), so the
/// Content-Type is all AVFoundation has to go on. Chrome sniffs and forgives;
/// Safari/WKWebView does not.
fn m4a_mime() -> mime::Mime {
    "audio/mp4".parse().expect("static mime string")
}

async fn get_audio(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    req: Request,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let path = state.read_audio_path(&id);
    if !path.exists() {
        return Err(ApiError::not_found(format!("audio for '{id}' not found")));
    }
    // ServeFile handles Range requests (scrubbing on iOS Safari needs 206s).
    let res = ServeFile::new_with_mime(path, &m4a_mime())
        .oneshot(req)
        .await
        .map_err(|e| ApiError::internal(format!("serve audio: {e}")))?;
    Ok(res.into_response())
}

// ── Audio sync surface ─────────────────────────────────────────────────────
//
// Three routes the (credentialed) client's Drive-upload loop drives. The
// daemon stays deliberately Drive-unaware: it serves bytes + checksums and
// deletes on command; all cloud I/O happens in the client under the user's
// token (CLAUDE.md: the daemon holds no cloud credential).

/// `GET /v2/episodes/{id}/subtitles` — the raw subtitle track exactly as
/// captured, including a full track restored from Drive.
async fn get_subtitles(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let root = library_sources::root_for(&state.config.library_dir, &id);
    let store = episode_store::EpisodeStore::find_by_library_id(&root, &id)
        .map_err(|_| {
            ApiError::not_found(
                "Full subtitles are unavailable for this recording",
            )
        })?;
    let path = store
        .map(|store| store.subtitles_path())
        .unwrap_or_else(|| episode_store::restored_subtitles_path(&root, &id));
    let bytes = std::fs::read(path).map_err(|_| {
        ApiError::not_found(format!("subtitles for '{id}' not found"))
    })?;
    Ok((
        [(
            axum::http::header::CONTENT_TYPE,
            "text/plain; charset=utf-8",
        )],
        bytes,
    )
        .into_response())
}

/// `GET /v2/episodes/{id}/sidecar` — the sidecar file's raw bytes, byte-exact
/// so its MD5 matches the sync-manifest (the parsed `/v2/episodes/{id}`
/// re-serializes and would not). Used by the upload loop.
async fn get_sidecar_raw(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let bytes = std::fs::read(state.read_sidecar_path(&id)).map_err(|_| {
        ApiError::not_found(format!("episode '{id}' not found"))
    })?;
    Ok((
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        bytes,
    )
        .into_response())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncFileEntry {
    /// `audio` | `sidecar` | `subtitles` | `recap`.
    kind: &'static str,
    size: u64,
    /// Lowercase hex MD5 — Drive reports the same (`md5Checksum`), so the
    /// client can verify the whole disk→webview→Drive chain byte-for-byte
    /// before asking the daemon to delete.
    md5: String,
    sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncManifest {
    episode_id: String,
    /// The durable identity Drive files are keyed on (never recycled, unlike
    /// the episode id). `None` for legacy flat ingests without a take store —
    /// the client substitutes `ingest:<episodeId>`.
    capture_id: Option<String>,
    drive_sync_eligible: bool,
    sync_version: Option<String>,
    lang: Option<String>,
    title: Option<String>,
    /// A capture session is open right now — don't sync.
    capturing: bool,
    /// Newest take's wall-clock time — the client's quiescence signal.
    last_take_at_ms: Option<i64>,
    subtitles_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    restore_revision: Option<String>,
    files: Vec<SyncFileEntry>,
}

/// `GET /v2/episodes/{id}/sync-manifest` — everything the upload loop needs
/// to decide skip/create/update and to verify uploads: per-file sizes + MD5s
/// (computed streaming, off the request thread) plus the capture-activity
/// signals.
async fn get_sync_manifest(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let manifest = tokio::task::spawn_blocking(move || {
        let library = &state.config.library_dir;
        let discovered =
            episode_store::EpisodeStore::find_by_library_id(library, &id)?;
        let lock = episode_store::recording_lock(
            library,
            &id,
            discovered
                .as_ref()
                .map(episode_store::EpisodeStore::capture_id),
        );
        let _serialized = lock.lock();
        let store =
            episode_store::EpisodeStore::find_by_library_id(library, &id)?;
        if store.as_ref().map(|s| s.capture_id())
            != discovered.as_ref().map(|s| s.capture_id())
        {
            return Err(ApiError::conflict("Recording changed during sync"));
        }
        build_sync_manifest(&state, id, store.as_ref(), owner.as_deref())
    })
    .await
    .map_err(|e| ApiError::internal(format!("manifest task: {e}")))??;
    Ok(([("cache-control", "private, no-store")], Json(manifest)))
}

fn build_sync_manifest(
    state: &AppState,
    id: String,
    store: Option<&episode_store::EpisodeStore>,
    owner: Option<&str>,
) -> Result<SyncManifest, ApiError> {
    let sidecar = state.load_sidecar(&id)?;
    let (capture_id, subtitles_format, last_take_at_ms, subtitles_path) =
        match &store {
            Some(s) => (
                Some(s.capture_id().to_string()),
                Some(s.subtitles_format().to_string()),
                s.last_take_at_ms()?,
                Some(s.subtitles_path()),
            ),
            None => {
                let path = episode_store::restored_subtitles_path(
                    &state.config.library_dir,
                    &id,
                );
                let format = path.is_file().then(|| "txt".to_string());
                (None, format, None, Some(path))
            }
        };
    let capturing = capture_id
        .as_deref()
        .map(|cid| {
            capture::CaptureManager::global(&state.config.library_dir)
                .is_active(cid)
                || episode_store::store_lock(cid).pending_finishes() != 0
        })
        .unwrap_or(false);

    let restore_revision =
        read_restore_revision(&state.config.library_dir, &id).map_err(|e| {
            ApiError::internal(format!("restore revision: {e}"))
        })?;
    let files = sync_files(state, &id, subtitles_path)
        .map_err(|e| ApiError::internal(format!("manifest hash: {e}")))?;
    use sha2::Digest;
    let sync_version = owner
        .zip(store)
        .filter(|(owner, store)| !capturing && store.may_sync_to(owner))
        .map(|(owner, store)| {
            let snapshot = serde_json::json!([
                owner,
                id,
                store.capture_id(),
                store.sync_revision(),
                restore_revision,
                files
            ]);
            format!("{:x}", sha2::Sha256::digest(snapshot.to_string()))
        });
    let drive_sync_eligible = owner
        .zip(store)
        .is_some_and(|(owner, store)| store.may_sync_to(owner));
    Ok(SyncManifest {
        episode_id: id,
        capture_id,
        drive_sync_eligible,
        sync_version,
        lang: sidecar.lang.clone(),
        title: sidecar.title.clone(),
        capturing,
        last_take_at_ms,
        subtitles_format,
        restore_revision,
        files,
    })
}

fn sync_files(
    state: &AppState,
    id: &str,
    subtitles_path: Option<PathBuf>,
) -> std::io::Result<Vec<SyncFileEntry>> {
    let mut candidates: Vec<(&'static str, PathBuf)> = vec![
        ("audio", state.audio_path(id)),
        ("sidecar", state.sidecar_path(id)),
        ("recap", state.recap_audio_path(id)),
    ];
    if let Some(path) = subtitles_path {
        candidates.push(("subtitles", path));
    }
    let mut files = Vec::new();
    for (kind, path) in candidates {
        match sync_file_checksums(&path) {
            Ok((size, md5, sha256)) => files.push(SyncFileEntry {
                kind,
                size,
                md5,
                sha256,
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(files)
}

fn sync_file_checksums(
    path: &std::path::Path,
) -> std::io::Result<(u64, String, String)> {
    use sha2::Digest;
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut md5 = md5::Md5::new();
    let mut sha256 = sha2::Sha256::new();
    let mut buffer = [0; 32 * 1024];
    let mut size = 0;
    loop {
        let len = file.read(&mut buffer)?;
        if len == 0 {
            break;
        }
        size += len as u64;
        md5.update(&buffer[..len]);
        sha256.update(&buffer[..len]);
    }
    Ok((
        size,
        format!("{:x}", md5.finalize()),
        format!("{:x}", sha256.finalize()),
    ))
}

/// `DELETE /v2/episodes/{id}` — the audio-sync ack: the client verified every
/// uploaded checksum against Drive, so local artifacts go (deliverable,
/// sidecar, recap, and — see below — usually the take store). 409 while a
/// capture session is open for this episode. Deliberately
/// destructive-by-contract: after this, the user's Drive holds the only copy.
///
/// `?force=true` additionally discards a MULTI-TAKE store, which the sync loop
/// must never do — see the guard below. An explicit user-initiated delete sets
/// it, because the user asked for the episode to be gone.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteEpisodeQuery {
    #[serde(default)]
    force: bool,
    sync_version: Option<String>,
}

async fn delete_episode(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Query(q): Query<DeleteEpisodeQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    delete_checked(state, id, q.force, owner, q.sync_version, None, || {}).await
}

// A separate route makes older daemons fail closed on a sync ack.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncAck {
    sync_version: Option<String>,
    capture_id: Option<String>,
    restore_revision: Option<String>,
    files: serde_json::Value,
}

async fn delete_synced_episode(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(ack): Json<SyncAck>,
) -> Result<Json<serde_json::Value>, ApiError> {
    delete_checked(
        state,
        id,
        false,
        owner,
        ack.sync_version.clone(),
        Some(ack),
        || {},
    )
    .await
}

async fn delete_checked(
    state: Arc<AppState>,
    id: String,
    force: bool,
    owner: Option<String>,
    sync_version: Option<String>,
    ack: Option<SyncAck>,
    before_mutation: impl FnOnce() + Send + 'static,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let library = state.config.library_dir.clone();
    let deleted = tokio::task::spawn_blocking(
        move || -> Result<Vec<String>, ApiError> {
            let discovered =
                episode_store::EpisodeStore::find_by_library_id(&library, &id)?;
            let lock = episode_store::recording_lock(
                &library,
                &id,
                discovered
                    .as_ref()
                    .map(episode_store::EpisodeStore::capture_id),
            );
            let _serialized = lock.lock();
            let store =
                episode_store::EpisodeStore::find_by_library_id(&library, &id)?;
            if store.as_ref().map(|s| s.capture_id())
                != discovered.as_ref().map(|s| s.capture_id())
            {
                return Err(ApiError::conflict(
                    "Recording changed during sync",
                ));
            }
            let manager = capture::CaptureManager::global(&library);
            let busy = || {
                ApiError::conflict(format!("capture in progress for '{id}'"))
            };
            let capture_key =
                store.as_ref().map(|s| s.capture_id()).unwrap_or(&id);
            let capture_lock = episode_store::store_lock(capture_key);
            if manager.is_active(capture_key)
                || capture_lock.pending_finishes() != 0
            {
                return Err(busy());
            }
            if let Some(s) = &store {
                // A store holding a DISABLED take is not recoverable from the
                // cloud.
                //
                // What syncs to Drive is the deliverable, rebuilt from the
                // ENABLED takes. For a fully-enabled store the deliverable
                // therefore already contains everything audible, and reclaiming
                // costs only the ability to re-cut later — a trade the founder
                // took deliberately (0.44.8) to get the space back, since
                // NOTHING was being reclaimed: every episode in a real library
                // had drifted past one take.
                //
                // A disabled take is different in kind. It is a decision that
                // exists nowhere else — the deliverable is precisely the
                // version WITHOUT it, so the cloud cannot answer what was
                // excluded or let the user undo it. That is the case 0.32.1 was
                // really protecting: the founder opened a two-take episode's
                // takes view, reordered, and the rebuild answered 404 because
                // the sync loop had removed the store underneath them.
                //
                // `?force=true` remains the deliberate override, used by the
                // user's own delete button.
                if !force {
                    let takes = s.takes().map_err(|_| {
                        ApiError::conflict("episode take record is unreadable")
                    })?;
                    if takes.iter().any(|take| !take.enabled) {
                        return Err(ApiError::conflict(format!(
                            "'{id}' has a disabled take missing from Drive"
                        )));
                    }
                }
            }
            if store.is_none()
                && !library.join(format!("{id}.sidecar.json")).exists()
                && !library.join(format!("{id}.m4a")).exists()
            {
                return Err(ApiError::not_found(format!(
                    "episode '{id}' not found"
                )));
            }
            let restored =
                episode_store::restored_subtitles_path(&library, &id);
            let verified =
                !force && (sync_version.is_some() || state.outbox.embedded());
            let manifest = if verified || ack.is_some() {
                let manifest = build_sync_manifest(
                    &state,
                    id.clone(),
                    store.as_ref(),
                    owner.as_deref(),
                )?;
                if (verified
                    && (sync_version.is_none()
                        || manifest.sync_version != sync_version))
                    || manifest.capturing
                    || !manifest.files.iter().any(|f| f.kind == "audio")
                    || !manifest.files.iter().any(|f| f.kind == "sidecar")
                {
                    return Err(ApiError::conflict(
                        "Recording changed during sync",
                    ));
                }
                Some(manifest)
            } else {
                None
            };
            if !force {
                if manifest.is_none()
                    && read_restore_revision(&library, &id)
                        .map_err(|e| {
                            ApiError::internal(format!("restore revision: {e}"))
                        })?
                        .is_some()
                {
                    return Err(ApiError::conflict("episode restore changed"));
                }
                let alternate = match &store {
                    Some(s) => {
                        s.has_alternate_subtitles()? || restored.exists()
                    }
                    None => {
                        ack.is_none()
                            && sync_version.is_none()
                            && restored.exists()
                    }
                };
                if alternate {
                    return Err(ApiError::conflict(
                        "episode has unacknowledged subtitles",
                    ));
                }
            }
            // Compare under the same store lock as deletion. A rebuild
            // may have finished while Drive was accepting the upload.
            if let (Some(ack), Some(manifest)) = (ack, manifest) {
                if manifest.capture_id != ack.capture_id
                    || manifest.restore_revision != ack.restore_revision
                    || serde_json::json!(manifest.files) != ack.files
                {
                    return Err(ApiError::conflict("episode files changed"));
                }
            }
            before_mutation();
            // Hashing may have taken long enough for a new capture to start.
            manager
                .while_inactive(capture_key, || {
                    if capture_lock.pending_finishes() != 0 {
                        return Err(busy());
                    }
                    episode_store::delete_episode_artifacts_unlocked(
                        &library, &id,
                    )
                    .map_err(ApiError::from)
                })
                .ok_or_else(busy)?
        },
    )
    .await
    .map_err(|e| ApiError::internal(format!("delete task: {e}")))??;
    Ok(Json(serde_json::json!({ "ok": true, "deleted": deleted })))
}

fn require_recording_writer(
    store: Option<&episode_store::EpisodeStore>,
    owner: Option<&str>,
) -> Result<(), ApiError> {
    if store
        .and_then(episode_store::EpisodeStore::sync_owner)
        .is_some_and(|expected| Some(expected) != owner)
    {
        return Err(ApiError::conflict(
            "This local recording belongs to another sync account",
        ));
    }
    Ok(())
}

fn with_recording_writer<T, F>(
    library: &std::path::Path,
    id: &str,
    owner: Option<&str>,
    write: F,
) -> Result<T, ApiError>
where
    F: FnOnce(Option<&episode_store::EpisodeStore>) -> Result<T, ApiError>,
{
    let discovered =
        episode_store::EpisodeStore::find_by_library_id(library, id)?;
    let capture_id = discovered
        .as_ref()
        .map(episode_store::EpisodeStore::capture_id);
    let lock = episode_store::recording_lock(library, id, capture_id);
    let _serialized = lock.lock();
    let current = episode_store::EpisodeStore::find_by_library_id(library, id)?;
    if current
        .as_ref()
        .map(episode_store::EpisodeStore::capture_id)
        != capture_id
    {
        return Err(ApiError::conflict("Local recording changed"));
    }
    require_recording_writer(current.as_ref(), owner)?;
    write(current.as_ref())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreBody {
    /// The sidecar file's exact text (written verbatim after validation).
    sidecar_json: String,
    /// The condensed `.m4a`, base64 (standard).
    audio_base64: String,
    /// Optional recap reel, base64.
    recap_base64: Option<String>,
    subtitles_base64: Option<String>,
}

/// `POST /v2/episodes/{id}/restore` — write a Drive-synced episode back onto
/// local disk. The inverse of `DELETE /v2/episodes/{id}`: recreates the
/// deliverable (`<id>.m4a` + `.sidecar.json`, and `.recap.m4a` if provided) so
/// the library survives a Drive disconnect. Restored episodes have no take
/// store (the takes were deleted at upload) — they behave like a flat ingest.
async fn post_restore(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(body): Json<RestoreBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    // Validate the sidecar parses (so we never write a corrupt library file),
    // but keep the exact bytes.
    serde_json::from_str::<Sidecar>(&body.sidecar_json)
        .map_err(|e| ApiError::bad_request(format!("invalid sidecar: {e}")))?;
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let audio = b64
        .decode(body.audio_base64.as_bytes())
        .map_err(|_| ApiError::bad_request("audio is not valid base64"))?;
    let recap =
        match body.recap_base64.as_deref() {
            Some(r) => Some(b64.decode(r.as_bytes()).map_err(|_| {
                ApiError::bad_request("recap is not valid base64")
            })?),
            None => None,
        };

    let subtitles = body
        .subtitles_base64
        .as_deref()
        .map(|raw| {
            b64.decode(raw.as_bytes()).map_err(|_| {
                ApiError::bad_request("subtitles are not valid base64")
            })
        })
        .transpose()?;
    let restored_subtitles = subtitles.is_some();
    let audio_path = state.audio_path(&id);
    let sidecar_path = state.sidecar_path(&id);
    let recap_path = state.recap_audio_path(&id);
    let subtitles_path =
        episode_store::restored_subtitles_path(&state.config.library_dir, &id);
    let library = state.config.library_dir.clone();
    let state_id = id.clone();
    tokio::task::spawn_blocking(move || {
        with_recording_writer(&library, &state_id, owner.as_deref(), |store| {
            if store.is_some() {
                return Err(ApiError::conflict(
                    "restore would replace a local take store",
                ));
            }
            let directory = audio_path.parent().ok_or_else(|| {
                ApiError::internal("restore path has no parent")
            })?;
            let revision =
                episode_store::restore_revision_path(&library, &state_id);
            restore_flat_files(
                directory,
                &revision,
                [
                    (audio_path.as_path(), Some(audio.as_slice())),
                    (recap_path.as_path(), recap.as_deref()),
                    (subtitles_path.as_path(), subtitles.as_deref()),
                    (
                        sidecar_path.as_path(),
                        Some(body.sidecar_json.as_bytes()),
                    ),
                ],
            )
        })
    })
    .await
    .map_err(|e| ApiError::internal(format!("restore task: {e}")))??;

    Ok(Json(serde_json::json!({
        "ok": true, "episodeId": id, "restoredSubtitles": restored_subtitles,
    })))
}

fn read_restore_revision(
    library: &std::path::Path,
    id: &str,
) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(episode_store::restore_revision_path(
        library, id,
    )) {
        Ok(revision) => Ok(Some(revision)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn restore_flat_files(
    directory: &std::path::Path,
    revision: &std::path::Path,
    artifacts: [(&std::path::Path, Option<&[u8]>); 4],
) -> Result<(), ApiError> {
    use std::io::{ErrorKind, Write};
    let failure =
        |e: std::io::Error| ApiError::internal(format!("restore write: {e}"));
    let conflict =
        || ApiError::conflict("restore would replace local episode files");
    std::fs::create_dir_all(directory).map_err(failure)?;

    let mut staged = Vec::new();
    for (path, content) in artifacts {
        let Some(content) = content else { continue };
        match std::fs::File::open(path) {
            Ok(file) => {
                if !restore_file_matches(file, content).map_err(failure)? {
                    return Err(conflict());
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {
                let mut file = tempfile::NamedTempFile::new_in(directory)
                    .map_err(failure)?;
                file.write_all(content).map_err(failure)?;
                staged.push((path, file));
            }
            Err(e) => return Err(failure(e)),
        }
    }

    // Publish the sidecar last so a partial restore is not listed.
    for (path, file) in staged {
        file.persist_noclobber(path)
            .map_err(|e| match e.error.kind() {
                ErrorKind::AlreadyExists => conflict(),
                _ => failure(e.error),
            })?;
    }
    // Refresh even on an identical retry: an older sync ACK can hold all
    // the same file hashes while waiting behind this restore's store lock.
    let mut file =
        tempfile::NamedTempFile::new_in(directory).map_err(failure)?;
    write!(file, "{}", uuid::Uuid::new_v4()).map_err(failure)?;
    file.persist(revision).map_err(|e| failure(e.error))?;
    Ok(())
}

fn restore_file_matches(
    mut file: std::fs::File,
    content: &[u8],
) -> std::io::Result<bool> {
    use std::io::Read;
    if file.metadata()?.len() != content.len() as u64 {
        return Ok(false);
    }
    let mut buffer = [0; 64 * 1024];
    for chunk in content.chunks(buffer.len()) {
        let bytes = &mut buffer[..chunk.len()];
        file.read_exact(bytes)?;
        if bytes != chunk {
            return Ok(false);
        }
    }
    Ok(true)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TakeImportBody {
    /// The synced sidecar's exact JSON (carries the span map).
    sidecar_json: String,
    /// The synced condensed `.m4a`, base64 (standard).
    audio_base64: String,
    /// The remote audio file's MD5 — the idempotency key for re-imports.
    source_md5: String,
    /// Wall-clock time of the remote copy (take ordering display); now if
    /// absent.
    created_at_ms: Option<i64>,
    sync_version: Option<String>,
}

/// `POST /v2/episodes/{id}/takes/import` — merge a synced (cloud) deliverable
/// back into the local take store.
///
/// The audio-sync client calls this when the cloud's audio differs from the
/// local build — i.e. a previous watch session was uploaded and its local
/// artifacts deleted, and a NEW capture of the same episode now exists. The
/// condensed audio is reconstructed into a media-time-true take via the
/// sidecar's span map ([`episode_store::reconstruct_media_true`]), appended at
/// LOWEST priority (local audio wins overlaps; the import fills the gaps), and
/// the deliverable is rebuilt — so coverage only ever EXPANDS across sessions
/// and devices, and watching half an episode per day converges on the full
/// episode. Idempotent on `sourceMd5`; 409 while a capture session is open.
async fn post_take_import(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(body): Json<TakeImportBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let library = state.config.library_dir.clone();
    let Some(store) =
        episode_store::EpisodeStore::find_by_library_id(&library, &id)?
    else {
        return Err(ApiError::not_found(format!(
            "no take store for episode '{id}'"
        )));
    };
    if capture::CaptureManager::global(&library).is_active(store.capture_id()) {
        return Err(ApiError::conflict(format!(
            "capture in progress for '{id}'"
        )));
    }
    if store.has_import(&body.source_md5)? {
        return Ok(Json(
            serde_json::json!({ "ok": true, "alreadyImported": true }),
        ));
    }
    let sidecar = serde_json::from_str::<Sidecar>(&body.sidecar_json)
        .map_err(|e| ApiError::bad_request(format!("invalid sidecar: {e}")))?;
    use base64::Engine as _;
    let audio = base64::engine::general_purpose::STANDARD
        .decode(body.audio_base64.as_bytes())
        .map_err(|_| ApiError::bad_request("audio is not valid base64"))?;
    let created_at_ms =
        body.created_at_ms.unwrap_or_else(episode_store::now_ms);
    let source_md5 = body.source_md5.clone();

    let lock_key = store.capture_id().to_string();
    let imported = tokio::task::spawn_blocking(
        move || -> Result<Option<(String, Vec<(i64, i64)>)>, ApiError> {
            // Appending the imported take and rebuilding is one read-modify-
            // write of the store, so it takes the store's lock like a finish
            // does — the 409 above only rules out a capture session that is
            // still OPEN, and a finish outlives its session by the length of a
            // condense. See `episode_store::store_lock`.
            let lock = episode_store::store_lock(&lock_key);
            let _serialized = lock.lock();
            let Some(mut store) =
                episode_store::EpisodeStore::open(&library, &lock_key)?
            else {
                return Err(ApiError::not_found(format!(
                    "take store '{lock_key}' disappeared while importing"
                )));
            };
            require_recording_writer(Some(&store), owner.as_deref())?;
            if let Some(expected) = body.sync_version.as_deref() {
                let current = build_sync_manifest(
                    &state,
                    id.clone(),
                    Some(&store),
                    owner.as_deref(),
                )?;
                if current.sync_version.as_deref() != Some(expected)
                    || lock.pending_finishes() > 0
                {
                    return Err(ApiError::conflict(
                        "Recording changed during sync",
                    ));
                }
            }
            if store.has_import(&source_md5)? {
                return Ok(None);
            }
            let scratch =
                library.join(format!(".import-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&scratch)
                .map_err(capture::CaptureError::from)?;
            let result = (|| -> Result<_, capture::CaptureError> {
                let condensed = scratch.join("condensed.m4a");
                std::fs::write(&condensed, &audio)?;
                let take = scratch.join("take.m4a");
                let covered = episode_store::reconstruct_media_true(
                    &sidecar, &condensed, &take,
                )?;
                let take_id = store.add_imported_take(
                    &take,
                    covered.clone(),
                    created_at_ms,
                    &source_md5,
                )?;
                episode_store::rebuild_deliverable(&store, &library)?;
                Ok(Some((take_id, covered)))
            })();
            let _ = std::fs::remove_dir_all(&scratch);
            result.map_err(ApiError::from)
        },
    )
    .await
    .map_err(|e| ApiError::internal(format!("import task: {e}")))??;

    let Some((take_id, covered)) = imported else {
        return Ok(Json(
            serde_json::json!({ "ok": true, "alreadyImported": true }),
        ));
    };
    let covered_ms: i64 = covered.iter().map(|(a, b)| b - a).sum();
    Ok(Json(serde_json::json!({
        "ok": true,
        "alreadyImported": false,
        "takeId": take_id,
        "coveredMs": covered_ms,
    })))
}

// ── Events ───────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeardBody {
    episode_id: String,
    line_id: usize,
    #[allow(dead_code)] // logged with the event source later; accepted now
    media_time_ms: Option<i64>,
}

/// Playback exposure (Level 1): every reportable token in the line is stored
/// as a raw `TokenEncounter` (SURFACE form, not lemma — lemmatization is a
/// Level-2 derivation). Complete exposure data is what makes ear-time stats
/// possible; the projection shields Known lemmas. (Only FLAG fan-out filters
/// Known, per the design.)
async fn post_heard(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<HeardBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let sidecar = state.load_sidecar(&body.episode_id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let line = sidecar
        .lines
        .iter()
        .find(|l| l.index == body.line_id)
        .ok_or_else(|| {
            ApiError::not_found(format!("line {} not in episode", body.line_id))
        })?;

    let source =
        Some(format!("episode:{}:line:{}", body.episode_id, body.line_id));
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.as_deref());
    let mut n = 0u64;
    for token in analyzer.reportable_lemmas(&line.text) {
        let mut e = TokenEncounter::new(&lang, &token.surface, source.clone());
        e.reading = token.reading;
        e.pos = Some(token.pos);
        store.insert_encounter(&e)?;
        n += 1;
    }
    Ok(Json(serde_json::json!({ "lemmas": n })))
}

/// One glossed-word entry. Pre-SV-20 extensions send bare word strings;
/// SV-20+ sends `{word, gloss}` so the shown label is persisted on the
/// encounter (the reviewer keys sense pairs off it). Untagged: both shapes
/// deserialize from the same field.
///
/// `dwellMs` (2026-08-18) is meaningful only on a HOVER entry: how long the
/// revealed label stayed on screen. Absent means no qualifying dwell is
/// claimed — an old client, or a reveal the user mined from.
#[derive(Deserialize)]
#[serde(untagged)]
enum GlossedEntry {
    Word(String),
    #[serde(rename_all = "camelCase")]
    Labeled {
        word: String,
        gloss: String,
        dwell_ms: Option<i64>,
    },
}

impl GlossedEntry {
    /// (lowercased word key, shown label if any, measured hover dwell if any)
    fn parts(&self) -> (String, Option<String>, Option<i64>) {
        match self {
            GlossedEntry::Word(w) => (w.to_lowercase(), None, None),
            GlossedEntry::Labeled {
                word,
                gloss,
                dwell_ms,
            } => {
                let label = gloss.trim();
                (
                    word.to_lowercase(),
                    (!label.is_empty()).then(|| label.to_string()),
                    // A negative dwell is a clock artifact, not a reading:
                    // drop it rather than let it read as "no dwell claimed"
                    // by accident of sign.
                    dwell_ms.filter(|ms| *ms >= 0),
                )
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelfAudioBody {
    /// Is Savi making sound right now? Sent `true` when an utterance or the
    /// player starts and re-sent every few seconds while it lasts, `false`
    /// when it stops.
    playing: bool,
}

/// Savi's own audio started or stopped (the reviewer speaking a card, the
/// re-listen player). While it is playing, ambient records nothing at all —
/// see [`AppState::ambient_should_skip`].
async fn post_self_audio(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SelfAudioBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    state.note_self_audio(body.playing);
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WatchedBody {
    lang: String,
    text: String,
    source: Option<String>,
    occurred_at_ms: Option<i64>,
    /// Word forms that carried an inline gloss label while the line displayed
    /// (SV-12/13) — stored as `glossed` (passive aided), with the label text
    /// when the extension sends it (SV-20).
    #[serde(default)]
    glossed_words: Vec<GlossedEntry>,
    /// Word forms whose gloss the user revealed on demand (hover) — stored as
    /// `hover_glossed` (active lookup). An inline label wins when a word
    /// appears in both lists (it was already on screen).
    #[serde(default)]
    hover_glossed_words: Vec<GlossedEntry>,
}

/// Watch-time exposure (Level 1): the extension posts each subtitle line as it
/// is displayed. Unlike `heard`, no stored episode exists yet during live
/// watching, so the line arrives as raw text + language and is tokenized at
/// receipt. Same storage contract as `heard`: raw SURFACE tokens, noise
/// filtered, lemmatization deferred to Level 2.
async fn post_watched(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<WatchedBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.text.trim().is_empty() {
        return Err(ApiError::bad_request("text must not be blank"));
    }
    use savi_core::encounter::EncounterContext;

    // Capture heartbeat: watched lines flow steadily during real watching —
    // for audio-less captures they're the ONLY steady signal — so an open
    // session for this episode is alive, not an orphan. Source shape:
    // `watch:<episodeId>:<lineStartMs>`.
    if let Some(rest) = body
        .source
        .as_deref()
        .and_then(|s| s.strip_prefix("watch:"))
    {
        if let Some(episode_id) = rest.rsplit_once(':').map(|(id, _)| id) {
            capture::CaptureManager::global(&state.config.library_dir)
                .touch(&capture::safe(episode_id));
        }
        // …and the same steady signal tells ambient capture to leave the
        // browser alone: this line is already being recorded, from subtitles,
        // far better than ASR could.
        state.note_browser_activity();
    }

    let lang = normalize_lang(&body.lang);
    let analyzer = state.analyzer(&lang)?;
    let glossed_words: std::collections::HashMap<String, Option<String>> = body
        .glossed_words
        .iter()
        .map(|e| {
            let (word, label, _) = e.parts();
            (word, label)
        })
        .collect();
    let hover_words: std::collections::HashMap<
        String,
        (Option<String>, Option<i64>),
    > = body
        .hover_glossed_words
        .iter()
        .map(|e| {
            let (word, label, dwell) = e.parts();
            (word, (label, dwell))
        })
        .collect();

    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.as_deref());
    let mut n = 0u64;
    let mut glossed_n = 0u64;
    let mut hover_n = 0u64;
    for token in analyzer.reportable_lemmas(&body.text) {
        let mut e =
            TokenEncounter::new(&lang, &token.surface, body.source.clone());
        e.reading = token.reading;
        e.pos = Some(token.pos);
        let key = token.surface.to_lowercase();
        // Inline label wins: if it was on screen, the exposure was passive
        // regardless of a (redundant) hover.
        e.encounter_context = if let Some(label) = glossed_words.get(&key) {
            glossed_n += 1;
            e.gloss = label.clone();
            EncounterContext::Glossed
        } else if let Some((label, dwell)) = hover_words.get(&key) {
            hover_n += 1;
            e.gloss = label.clone();
            e.hover_dwell_ms = *dwell;
            EncounterContext::HoverGlossed
        } else {
            EncounterContext::Bare
        };
        // Only if it is believable. A client that sends a MEDIA time here
        // (1711 ms = 1.7 s into an episode) poisons the word's memory state
        // permanently: the log is append-only, so a bad instant cannot be
        // edited out later. Falling back to the daemon's own clock loses a
        // little precision and keeps the row usable.
        if let Some(at) = body
            .occurred_at_ms
            .filter(|at| savi_core::review::plausible_instant(*at))
        {
            e.occurred_at_ms = at;
        }
        store.insert_encounter(&e)?;
        n += 1;
    }
    Ok(Json(serde_json::json!({ "tokens": n,
             "glossed": glossed_n,
             "hoverGlossed": hover_n })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionBody {
    /// Client-generated UUID. REQUIRED — unlike the other write routes, which
    /// mint ids server-side. A session carries minutes of credit, so a retry
    /// after a dropped response must land on the same row rather than
    /// double-crediting; the client owns the identity that makes that work.
    id: String,
    kind: String,
    lang: String,
    source: Option<String>,
    engaged_ms: i64,
    started_at_ms: i64,
    ended_at_ms: i64,
    /// Device UTC offset in minutes east of UTC at capture time.
    #[serde(default)]
    tz_offset_min: i32,
    /// Speech-exposure stats for measured WPM (SV-30): overlap-merged speech
    /// ms + raw whitespace tokens of the cues played during this block, and
    /// the gloss environment. All optional — emitters that can't measure send
    /// nothing, and `sanitize` drops incoherent halves.
    #[serde(default)]
    speaking_ms: Option<i64>,
    #[serde(default)]
    spoken_token_count: Option<i64>,
    /// `"bare"` | `"glossed"`; anything else degrades to absent.
    #[serde(default)]
    gloss_mode: Option<String>,
}

/// Engaged learning time (SV-21): the extension posts one finished block of
/// actively-engaged time. The clock lives client-side — only the page can see
/// playback state, visibility, focus, and interaction — so this route just
/// validates and stores.
async fn post_events_session(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<SessionBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.id.trim().is_empty() {
        return Err(ApiError::bad_request("id must not be blank"));
    }
    let Some(kind) = savi_core::engagement::ActivityKind::parse(&body.kind)
    else {
        return Err(ApiError::bad_request("unknown activity kind"));
    };

    let mut session = savi_core::engagement::EngagementSession {
        id: body.id,
        kind,
        lang: normalize_lang(&body.lang),
        source: body.source.clone(),
        engaged_ms: body.engaged_ms,
        started_at_ms: body.started_at_ms,
        ended_at_ms: body.ended_at_ms,
        tz_offset_min: body.tz_offset_min,
        speaking_ms: body.speaking_ms,
        spoken_token_count: body.spoken_token_count,
        gloss_mode: body
            .gloss_mode
            .as_deref()
            .and_then(savi_core::engagement::GlossMode::parse),
        created_at_ms: savi_core::event::now_ms(),
    };

    // Clamp, don't reject (see EngagementSession::sanitize): this row is
    // already in the client's hands and a 4xx would just have it retried
    // forever. A row with nothing creditable left is accepted and dropped.
    if !session.sanitize(savi_core::event::now_ms()) {
        return Ok(Json(
            serde_json::json!({ "ok": true, "stored": false, "engagedMs": 0 }),
        ));
    }

    // Capture heartbeat, same as `watched`. This matters most in exactly the
    // case watched-lines can't cover: a long pause spent studying one line
    // emits no new lines at all, so without this the orphan sweep could
    // auto-finish a capture the user is actively working through.
    if let Some(episode_id) = body
        .source
        .as_deref()
        .and_then(|s| s.strip_prefix("watch:"))
    {
        capture::CaptureManager::global(&state.config.library_dir)
            .touch(&capture::safe(episode_id));
    }

    let engaged_ms = session.engaged_ms;
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.as_deref());
    store.insert_session(&session)?;
    Ok(Json(serde_json::json!({ "ok": true,
             "stored": true,
             "engagedMs": engaged_ms })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FlagBody {
    episode_id: String,
    line_id: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FlaggedLemma {
    lemma: String,
    reading: Option<String>,
    bucket: Option<Bucket>,
}

/// Line flag: fan out per-lemma `flagged` events ONLY for non-Known lemmas
/// (design: flagging a line must not demote words the user already knows).
async fn post_flag(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<FlagBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let sidecar = state.load_sidecar(&body.episode_id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let line = sidecar
        .lines
        .iter()
        .find(|l| l.index == body.line_id)
        .ok_or_else(|| {
            ApiError::not_found(format!("line {} not in episode", body.line_id))
        })?;

    let source =
        Some(format!("episode:{}:line:{}", body.episode_id, body.line_id));
    let store = state.store.lock().unwrap();
    // One Level-2 pass over the user's history gives every lemma's prior
    // bucket, so the Known shield is applied without a per-token DB round-trip.
    let prior = savi_core::vocab::buckets(&*store, &lang, |e| {
        analyzer
            .reportable_lemmas(&e.surface)
            .into_iter()
            .next()
            .map(|t| t.lemma)
    })?;
    let store = store.outbox(owner.as_deref());
    let mut flagged = Vec::new();
    for token in analyzer.reportable_lemmas(&line.text) {
        let bucket = prior.get(&token.lemma).copied();
        if bucket == Some(Bucket::Known) {
            continue;
        }
        store.insert_action(&LearningAction::flagged(
            &lang,
            &token.lemma,
            source.clone(),
        ))?;
        flagged.push(FlaggedLemma {
            lemma: token.lemma,
            reading: token.reading,
            bucket,
        });
    }
    Ok(Json(serde_json::json!({ "flagged": flagged })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarkKnownBody {
    lang: String,
    lemma: String,
}

async fn post_mark_known(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<MarkKnownBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.as_deref());
    store.insert_action(&LearningAction::marked_known(
        &body.lang,
        &body.lemma,
    ))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(serde::Deserialize)]
struct OutboxQuery {
    limit: Option<u32>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutboxAck {
    #[serde(default)]
    encounter_ids: Vec<String>,
    #[serde(default)]
    action_ids: Vec<String>,
    #[serde(default)]
    session_ids: Vec<String>,
}

/// Outbox drain (push-only sync). The client (the desktop shell) reads pending
/// events here and pushes them to the cloud under the user's token, then acks
/// the ids the cloud accepted. The daemon itself never talks to the cloud and
/// holds no credential — the cloud is the sole source of truth + Level-2
/// engine, so the word report is read from the cloud, not here.
async fn get_outbox(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<AppState>>,
    Query(q): Query<OutboxQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let limit = q.limit.unwrap_or(500);
    let owner = state.outbox.drain(&headers)?;
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.0.as_deref());
    let encounters = store.pending_encounters(limit)?;
    let actions = store.pending_actions(limit)?;
    let sessions = store.pending_sessions(limit)?;
    // No review stream here — reviews originate in the UI and go straight to
    // the cloud (see docs/review-algorithm.md), unlike engaged time, which the
    // extension writes through the daemon.
    let batch = savi_core::sync::EventBatch {
        encounters,
        actions,
        sessions,
        ..Default::default()
    };
    Ok(([("x-savi-outbox", "scoped-v1")], Json(batch)))
}

/// Mark outbox rows the cloud has accepted as synced. Idempotent.
async fn post_outbox_ack(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<AppState>>,
    Json(body): Json<OutboxAck>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let owner = state.outbox.drain(&headers)?;
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.0.as_deref());
    store.mark_encounters_synced(&body.encounter_ids)?;
    store.mark_actions_synced(&body.action_ids)?;
    store.mark_sessions_synced(&body.session_ids)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ── Dictionary (JMdict hover/tap lookup) ─────────────────────────────────

/// JP→EN dictionary lookup for tap-to-define. Only Japanese is embedded
/// (JMdict); other languages return an empty result so the caller falls back
/// gracefully. `term` is a dictionary form (the player passes a token's lemma)
/// or a surface form.
async fn get_dict(
    Path((lang, term)): Path<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let base = normalize_lang(&lang);
    let (entries, kanji) = if base == "ja" {
        // Lead with a grammar note for function words (particles/auxiliaries)
        // so the grammatical role outranks any homonym; the real entries
        // follow.
        let mut entries = crate::dict::lookup(&term);
        if let Some(g) = crate::dict::grammar_entry(&term) {
            entries.insert(0, g);
        }
        (entries, crate::kanji::breakdown(&term))
    } else {
        (Vec::new(), Vec::new())
    };
    let metadata = if base == "ja" {
        savi_study::dict::reading_metadata(&term)
    } else {
        serde_json::Value::Null
    };
    Ok(Json(serde_json::json!({ "lang": base,
             "term": term,
             "entries": entries,
             "kanji": kanji,
             "metadata": metadata })))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KanjiFullView {
    #[serde(flatten)]
    info: crate::kanji::KanjiInfo,
    examples: Vec<crate::dict::KanjiExample>,
}

/// Full per-kanji breakdown for one word — KANJIDIC readings/meanings, RTK
/// keyword + components + mnemonic stories, plus example compound words. The
/// example scan is heavier than a hover dict lookup, so this is its own
/// endpoint (the tap panel calls it; the hover popup keeps the lean dict
/// kanji).
async fn get_kanji(
    Path((lang, term)): Path<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let base = normalize_lang(&lang);
    if base != "ja" {
        return Ok(Json(
            serde_json::json!({ "lang": base, "term": term, "kanji": [] }),
        ));
    }
    let term_for_task = term.clone();
    let kanji = tokio::task::spawn_blocking(move || {
        crate::kanji::breakdown(&term_for_task)
            .into_iter()
            .map(|info| {
                let examples = info
                    .kanji
                    .chars()
                    .next()
                    .map(|c| crate::dict::words_with_kanji(c, 6))
                    .unwrap_or_default();
                KanjiFullView { info, examples }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| ApiError::internal(format!("kanji task: {e}")))?;
    Ok(Json(
        serde_json::json!({ "lang": base, "term": term, "kanji": kanji }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenizeBody {
    lang: String,
    text: String,
}

/// Tokenize an arbitrary line into ordered tokens (surface + furigana + lemma)
/// — the extension's live-subtitle hover dictionary tokenizes each on-screen
/// subtitle this way, then maps the word under the cursor to its lemma. Tokens
/// concatenate back to the input, so the caller can compute offsets. Requires
/// an analyzer for the language.
async fn post_tokenize(
    State(state): State<Arc<AppState>>,
    Json(body): Json<TokenizeBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let lang = normalize_lang(&body.lang);
    let analyzer = state.analyzer(&lang)?;
    let text = body.text;
    let lang_for_task = lang.clone();
    // Merge over-split compounds (e.g. IPADIC's 理事 + 長 → 理事長) so a hover
    // resolves the whole dictionary word, not a bare fragment.
    let (tokens, raw_tokens) = tokio::task::spawn_blocking(move || {
        let raw = annotate_line(analyzer.as_ref(), &text);
        let merged = crate::dict::merge_compounds(&lang_for_task, raw.clone());
        (merged, raw)
    })
    .await
    .map_err(|e| ApiError::internal(format!("tokenize task: {e}")))?;
    Ok(Json(serde_json::json!({ "lang": lang,
             "tokens": tokens,
             "rawTokens": raw_tokens })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SegmentBody {
    lang: String,
    text: String,
    #[serde(default)]
    prev_lines: Vec<String>,
    #[serde(default)]
    next_lines: Vec<String>,
    #[serde(default)]
    episode_id: Option<String>,
}

/// AI context-aware segmentation of one line (resolves でも-conjunction vs で+も,
/// は-topic vs 葉, …). Returns a SUPERSET of `/v2/tokenize`: `{lang, ai, tokens}`
/// where each token carries the usual {text, reading?, lemma?} plus optional
/// {gloss, grammar} when AI-segmented. `ai:false` falls back to the rule-based
/// tokens, so the endpoint always returns something renderable — no provider /
/// offline / a hallucinated split that won't reconcile → today's behavior.
async fn post_segment(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Extension(account): Extension<AccountStatus>,
    Json(body): Json<SegmentBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let lang = normalize_lang(&body.lang);
    // 400 for unsupported langs (matches tokenize)
    let analyzer = state.analyzer(&lang)?;
    let library_dir = state.config.library_dir.clone();
    let cloud_url = state.config.cloud_url.clone();
    // moved into the blocking task; `lang` stays for the response
    let lang_for_task = lang.clone();
    let SegmentBody {
        text,
        prev_lines,
        next_lines,
        episode_id,
        ..
    } = body;

    let (ai, tokens) = tokio::task::spawn_blocking(move || {
        // Relay the caller's JWT to the cloud AI proxy (SV-16). Empty jwt (a
        // LAN-token caller) → the cloud call is skipped, falling back below.
        let cloud = enrichment::Cloud {
            base_url: &cloud_url,
            jwt: &jwt,
        };
        let seg_cache = library_dir.join(".segment");
        let enrich_cache = library_dir.join(".enrichment");
        // Reuse the episode gist (same .enrichment cache as mining) for scene
        // context.
        let gist = episode_id
            .as_deref()
            .and_then(|id| episode_transcript(&library_dir, id))
            .and_then(|lines| {
                enrichment::episode_gist(&cloud, &enrich_cache, &lines)
            });
        match enrichment::segment_line(
            &cloud,
            &seg_cache,
            &lang_for_task,
            &text,
            &prev_lines,
            &next_lines,
            gist.as_deref(),
            analyzer.as_ref(),
        ) {
            Some(chunks) => {
                (true, serde_json::to_value(chunks).unwrap_or_default())
            }
            None => {
                let toks = crate::dict::merge_compounds(
                    &lang_for_task,
                    annotate_line(analyzer.as_ref(), &text),
                );
                (false, serde_json::to_value(toks).unwrap_or_default())
            }
        }
    })
    .await
    .map_err(|e| ApiError::internal(format!("segment task: {e}")))?;

    // Same contract as /v2/explain: `ai:false` names its reason. The rule-based
    // tokens are still returned either way — the fallback is the feature.
    Ok(Json(if ai {
        serde_json::json!({ "lang": lang, "ai": ai, "tokens": tokens })
    } else {
        serde_json::json!({
            "lang": lang, "ai": ai, "tokens": tokens,
            "unavailable": account.unavailable_reason().unwrap_or("provider"),
        })
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExplainBody {
    term: String,
    #[serde(default)]
    reading: Option<String>,
    text: String,
    #[serde(default)]
    prev_lines: Vec<String>,
    #[serde(default)]
    next_lines: Vec<String>,
    #[serde(default)]
    episode_id: Option<String>,
}

/// A professor-style explanation of ONE word in the context of its sentence —
/// what it means here, its nuance, grammatical role, and why it's used. Returns
/// `{explanation}` (null when no provider is configured or all fail — the panel
/// keeps the dictionary entry it already showed).
async fn post_explain(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Extension(account): Extension<AccountStatus>,
    Json(body): Json<ExplainBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let library_dir = state.config.library_dir.clone();
    let cloud_url = state.config.cloud_url.clone();
    let ExplainBody {
        term,
        reading,
        text,
        prev_lines,
        next_lines,
        episode_id,
    } = body;

    let explanation = tokio::task::spawn_blocking(move || {
        let cloud = enrichment::Cloud {
            base_url: &cloud_url,
            jwt: &jwt,
        };
        let explain_cache = library_dir.join(".explain");
        let enrich_cache = library_dir.join(".enrichment");
        // Reuse the episode gist (same .enrichment cache as mining) for scene
        // context.
        let gist = episode_id
            .as_deref()
            .and_then(|id| episode_transcript(&library_dir, id))
            .and_then(|lines| {
                enrichment::episode_gist(&cloud, &enrich_cache, &lines)
            });
        enrichment::explain_word(
            &cloud,
            &explain_cache,
            &term,
            reading.as_deref(),
            &text,
            &prev_lines,
            &next_lines,
            gist.as_deref(),
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("explain task: {e}")))?;

    // A null explanation names its reason: the account state when that's what
    // gated it, else "provider" — with a verified identity a provider really
    // was asked and gave nothing. (A cache hit can still answer for a caller
    // with no account; that's a success, not a reason to complain.)
    Ok(Json(match explanation {
        Some(_) => serde_json::json!({ "explanation": explanation }),
        None => serde_json::json!({
            "explanation": null,
            "unavailable": account.unavailable_reason().unwrap_or("provider"),
        }),
    }))
}

// ── Synthesis ────────────────────────────────────────────────────────────

async fn get_synthesis(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<EpisodeSynthesis>, ApiError> {
    let sidecar = state.load_sidecar(&id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let lines: Vec<(u32, String)> = sidecar
        .lines
        .iter()
        .map(|l| (l.index as u32, l.text.clone()))
        .collect();
    let store = state.store.lock().unwrap();
    let report = synthesize(&*store, analyzer.as_ref(), &id, &lines)?;
    Ok(Json(report))
}

// ── Annotated lines (furigana + word-status coloring) ────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnnotatedTokenView {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    parts: Vec<AnnotatedToken>,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lemma: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bucket: Option<Bucket>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnnotatedLine {
    index: usize,
    tokens: Vec<AnnotatedTokenView>,
}

/// Tokenized lines with per-token furigana readings + learning bucket — what
/// the player's furigana overlay and word-status coloring read. Requires an
/// analyzer for the episode's language (400 otherwise; the player falls back
/// to plain text). Tokenization runs off the request thread, then a single
/// store-lock resolves every token's bucket.
async fn get_annotated(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let sidecar = state.load_sidecar(&id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let lines: Vec<(usize, String)> = sidecar
        .lines
        .iter()
        .map(|l| (l.index, l.text.clone()))
        .collect();
    let state2 = state.clone();
    let lang2 = lang.clone();

    let annotated = tokio::task::spawn_blocking(move || {
        // Tokenize all lines first (no store lock during lindera work), then
        // take the lock once for every bucket lookup.
        let tokenized: Vec<(
            usize,
            Vec<(AnnotatedToken, Vec<AnnotatedToken>)>,
        )> = lines
            .into_iter()
            .map(|(idx, text)| {
                let raw = annotate_line(analyzer.as_ref(), &text);
                let merged = crate::dict::merge_compounds(&lang2, raw.clone());
                let mut raw = raw.into_iter().peekable();
                let tokens = merged
                    .into_iter()
                    .map(|token| {
                        let mut parts = Vec::new();
                        let mut bytes = 0;
                        while bytes < token.text.len() {
                            let Some(part) = raw.next() else {
                                break;
                            };
                            bytes += part.text.len();
                            parts.push(part);
                        }
                        if parts.len() <= 1 {
                            parts.clear();
                        }
                        (token, parts)
                    })
                    .collect();
                (idx, tokens)
            })
            .collect();
        let store = state2.store.lock().unwrap();
        // One Level-2 pass resolves every lemma's bucket up front; the
        // per-token lookups below are then a plain HashMap read.
        let prior = savi_core::vocab::buckets(&*store, &lang2, |e| {
            analyzer
                .reportable_lemmas(&e.surface)
                .into_iter()
                .next()
                .map(|t| t.lemma)
        })
        .unwrap_or_default();
        drop(store);
        tokenized
            .into_iter()
            .map(|(index, toks)| {
                let tokens = toks
                    .into_iter()
                    .map(|(t, parts)| {
                        let bucket = t
                            .lemma
                            .as_ref()
                            .and_then(|l| prior.get(l).copied());
                        AnnotatedTokenView {
                            parts,
                            text: t.text,
                            reading: t.reading,
                            lemma: t.lemma,
                            bucket,
                        }
                    })
                    .collect();
                AnnotatedLine { index, tokens }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| ApiError::internal(format!("annotate task: {e}")))?;

    Ok(Json(
        serde_json::json!({ "lang": lang, "lines": annotated }),
    ))
}

// ── Recap reel ───────────────────────────────────────────────────────────

const DEFAULT_RECAP_LIMIT: usize = 8;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecapBody {
    limit: Option<usize>,
    repeat: Option<u32>,
}

/// Which words deserve the reel: word-box entries first — graduation
/// candidates ahead of the rest (closest to Known, cheapest win), then by
/// in-episode frequency (the order `synthesize` already emits). An episode
/// whose word box is empty falls back to its `new` entries so the reel is
/// never empty for a fresh learner. Each word rides its FIRST line.
fn select_recap_words(
    synthesis: &EpisodeSynthesis,
    report: &BucketReport,
    limit: usize,
) -> Vec<recap::RecapWord> {
    let candidates: HashSet<&str> = report
        .word_box
        .iter()
        .filter(|e| e.graduation_candidate)
        .map(|e| e.lemma.as_str())
        .collect();

    let mut pool: Vec<&SynthesisEntry> = if synthesis.word_box.is_empty() {
        synthesis.new.iter().collect()
    } else {
        synthesis.word_box.iter().collect()
    };
    // Stable sort: lifts graduation candidates without disturbing the
    // occurrences-desc order within each group.
    pool.sort_by_key(|e| !candidates.contains(e.lemma.as_str()));

    pool.into_iter()
        .take(limit)
        .filter_map(|e| {
            let line_index = *e.line_indexes.first()? as usize;
            Some(recap::RecapWord {
                lemma: e.lemma.clone(),
                line_index,
            })
        })
        .collect()
}

/// Build (or rebuild) the episode's recap reel: select words from the word
/// box, plan line ×repeat blocks on the condensed timeline, assemble with
/// ffmpeg off the request thread, write `<id>.recap.m4a` into the library.
async fn post_recap(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(body): Json<RecapBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    tokio::task::spawn_blocking(move || {
        with_recording_writer(
            &state.config.library_dir,
            &id,
            owner.as_deref(),
            |_| {
                let sidecar = state.load_sidecar(&id)?;
                let lang = state.episode_lang(&sidecar);
                let analyzer = state.analyzer(&lang)?;
                let limit = body.limit.unwrap_or(DEFAULT_RECAP_LIMIT);
                if limit == 0 {
                    return Err(ApiError::bad_request(
                        "limit must be at least 1",
                    ));
                }
                let repeat = body.repeat.unwrap_or(recap::DEFAULT_REPEAT);

                let lines: Vec<(u32, String)> = sidecar
                    .lines
                    .iter()
                    .map(|l| (l.index as u32, l.text.clone()))
                    .collect();
                // Release the event store before building the reel.
                let words = {
                    let store = state.store.lock().unwrap();
                    let synthesis =
                        synthesize(&*store, analyzer.as_ref(), &id, &lines)?;
                    let report =
                        savi_core::vocab::report(&*store, &lang, |e| {
                            analyzer
                                .reportable_lemmas(&e.surface)
                                .into_iter()
                                .next()
                                .map(|t| t.lemma)
                        })?;
                    select_recap_words(&synthesis, &report, limit)
                };
                if words.is_empty() {
                    return Err(ApiError::bad_request(format!(
            "episode '{id}' has no recap-worthy words (word box and new are \
                 both empty)"
        )));
                }

                let output = recap::recap_for_episode(
                    &state.config.library_dir,
                    &id,
                    &sidecar,
                    &words,
                    repeat,
                )
                .map_err(|e| ApiError::bad_request(format!("recap: {e}")))?;
                Ok(Json(serde_json::json!({
                    "recapPath": output.audio_path,
                    "words": output.words,
                    "durationMs": output
                        .actual_duration_ms
                        .unwrap_or(output.planned_duration_ms),
                })))
            },
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("recap task: {e}")))?
}

/// Serve the recap reel like `get_audio` serves the episode: ServeFile with
/// Range support (iOS Safari scrubbing needs 206s), 404 when absent.
async fn get_recap_audio(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    req: Request,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let path = state.read_library_root(&id).join(format!("{id}.recap.m4a"));
    if !path.exists() {
        return Err(ApiError::not_found(format!(
            "recap audio for '{id}' not found"
        )));
    }
    let res = ServeFile::new_with_mime(path, &m4a_mime())
        .oneshot(req)
        .await
        .map_err(|e| ApiError::internal(format!("serve recap audio: {e}")))?;
    Ok(res.into_response())
}

// ── Ingest ───────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IngestBody {
    episode_id: String,
    subtitle_path: PathBuf,
    audio_path: PathBuf,
    title: Option<String>,
    lang: Option<String>,
}

/// Manual M1 ingest: condense runs off the request thread; sidecar metadata
/// (title/lang) is patched after, since condense doesn't know it.
async fn post_ingest(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<IngestBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&body.episode_id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    tokio::task::spawn_blocking(move || {
        let library = &state.config.library_dir;
        with_recording_writer(
            library,
            &body.episode_id,
            owner.as_deref(),
            |_| {
                // The source audio covers the whole subtitle track.
                let output = condense::condense(
                    &body.subtitle_path,
                    &body.audio_path,
                    library,
                    &body.episode_id,
                    None,
                )
                .map_err(|e| ApiError::bad_request(format!("condense: {e}")))?;
                // Patch sidecar metadata (read-modify-write; struct is
                // Deserialize).
                let mut sidecar = state.load_sidecar(&body.episode_id)?;
                if body.title.is_some() {
                    sidecar.title = body.title;
                }
                sidecar.lang =
                    body.lang.or(Some(state.config.default_lang.clone()));
                let pretty =
                    serde_json::to_string_pretty(&sidecar).map_err(|e| {
                        ApiError::internal(format!("sidecar rewrite: {e}"))
                    })?;
                std::fs::write(state.sidecar_path(&body.episode_id), pretty)
                    .map_err(|e| {
                        ApiError::internal(format!("sidecar write: {e}"))
                    })?;

                Ok(Json(serde_json::json!({
                    "audioPath": output.audio_path,
                    "sidecarPath": output.sidecar_path,
                    "totalLines": output.total_lines,
                    "keptDurationMs": output.kept_duration_ms,
                    "sourceDurationMs": output.source_duration_ms,
                })))
            },
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("ingest task: {e}")))?
}

// ── YouTube ingest ───────────────────────────────────────────────────────

impl From<youtube::YoutubeError> for ApiError {
    fn from(e: youtube::YoutubeError) -> Self {
        use youtube::YoutubeError as YE;
        let message = e.to_string();
        match e {
            // The caller can fix these by changing the request.
            YE::NotAYoutubeUrl(_)
            | YE::NoTrack { .. }
            | YE::AutoNotAllowed { .. }
            | YE::TranslatedRefused { .. } => ApiError::bad_request(message),
            // Our environment is wrong, not the request.
            YE::YtDlpNotFound | YE::Spawn(_) | YE::Io { .. } => {
                ApiError::internal(message)
            }
            // YouTube (via yt-dlp) failed or answered with something unusable.
            YE::YtDlp { .. } | YE::Metadata(_) | YE::MissingOutput { .. } => {
                ApiError::upstream(message)
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct YoutubeIngestBody {
    /// A YouTube watch/share/shorts URL, or a bare 11-character video id.
    url: String,
    /// Defaults to `yt-<videoId>`.
    episode_id: Option<String>,
    /// Caption language to fetch. Defaults to the daemon's `default_lang`.
    lang: Option<String>,
    /// Overrides the video's own title in the sidecar.
    title: Option<String>,
    /// Accept YouTube ASR when no human captions exist. Off by default —
    /// see `youtube::CaptionTrust`.
    #[serde(default)]
    allow_auto_captions: bool,
}

/// YouTube ingest: fetch timeline-true audio + the real caption track, then
/// condense exactly as the manual path does.
///
/// This is the ingest route that needs no alignment knob. Manual ingest
/// (`POST /v2/ingest`) takes audio the user captured "any old way", which is
/// timeline-suspect by construction; here `yt-dlp` gives us the full audio
/// stream from t=0 against captions timed to the same origin, so subtitle
/// timings drive the condense directly.
async fn post_ingest_youtube(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<YoutubeIngestBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let video_id = youtube::extract_video_id(&body.url)?;
    let episode_id = body
        .episode_id
        .unwrap_or_else(|| youtube::default_episode_id(&video_id));
    if !valid_id(&episode_id) {
        return Err(ApiError::bad_request(format!(
            "invalid episode id {episode_id:?}"
        )));
    }
    let lang = normalize_lang(
        body.lang.as_deref().unwrap_or(&state.config.default_lang),
    );

    // Downloads land under a dot-prefixed working dir, which `valid_id`
    // rejects — so a scratch dir can never be mistaken for an episode.
    //
    // The dir is per-REQUEST, not per-video: two concurrent ingests of the same
    // video would otherwise share one scratch dir and delete each other's
    // partial downloads mid-flight.
    let work_dir = state
        .config
        .library_dir
        .join(".youtube")
        .join(format!("{video_id}-{}", uuid::Uuid::new_v4()));
    let library = state.config.library_dir.clone();
    let allow_auto = body.allow_auto_captions;
    let (work, id, want_lang) =
        (work_dir.clone(), episode_id.clone(), lang.clone());

    let fetched = tokio::task::spawn_blocking(move || {
        let fetched = youtube::fetch(&video_id, &want_lang, allow_auto, &work)?;
        // Auto-captions are rolling windows; collapse before condensing or
        // duplicated text inflates every per-lemma exposure count.
        let (subtitles, collapsed_away) = youtube::normalize_subtitles(
            &fetched.subtitle_path,
            fetched.track.trust,
        )?;
        with_recording_writer(&library, &id, owner.as_deref(), |_| {
            let condensed = condense::condense(
                &subtitles,
                &fetched.audio_path,
                &library,
                &id,
                None,
            )
            .map_err(|e| ApiError::bad_request(format!("condense: {e}")))?;
            // Patch what condense couldn't know (it only ever saw two files).
            let mut sidecar = state.load_sidecar(&id)?;
            sidecar.title = body
                .title
                .or(fetched.meta.title.clone())
                .or(Some(id.clone()));
            sidecar.lang = Some(want_lang.clone());
            sidecar.source = Some(youtube::canonical_url(&fetched.meta.id));
            sidecar.caption_trust =
                Some(fetched.track.trust.as_str().to_string());
            let pretty =
                serde_json::to_string_pretty(&sidecar).map_err(|e| {
                    ApiError::internal(format!("sidecar rewrite: {e}"))
                })?;
            std::fs::write(state.sidecar_path(&id), pretty).map_err(|e| {
                ApiError::internal(format!("sidecar write: {e}"))
            })?;

            Ok((fetched, condensed, collapsed_away, sidecar))
        })
    })
    .await
    .map_err(|e| ApiError::internal(format!("youtube ingest task: {e}")))?;

    // The raw full-length download is scratch: the condensed .m4a and sidecar
    // are the deliverable, so it never becomes a stored copy of the source.
    // Cleaned on the error path too, hence before `?`.
    //
    // A failure here means source media IS still on disk, which contradicts the
    // promise this route makes — so it gets logged rather than swallowed. It is
    // still not fatal: the deliverable is already written, and failing the
    // request would be a worse answer than a leaked scratch dir.
    if let Err(e) = std::fs::remove_dir_all(&work_dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!(
                "savi youtube: could not remove scratch dir {} — the raw \
                 download is still on \
                 disk: {e}",
                work_dir.display()
            );
        }
    }
    let (fetched, output, collapsed_away, sidecar) = fetched?;

    Ok(Json(serde_json::json!({
        "episodeId": episode_id,
        "videoId": fetched.meta.id,
        "title": sidecar.title,
        "lang": lang,
        "captionTrust": fetched.track.trust.as_str(),
        "captionLangTag": fetched.track.lang_tag,
        "collapsedCues": collapsed_away,
        "audioPath": output.audio_path,
        "sidecarPath": output.sidecar_path,
        "totalLines": output.total_lines,
        "keptDurationMs": output.kept_duration_ms,
        "sourceDurationMs": output.source_duration_ms,
        // yt-dlp's own duration, so a caller can confirm the audio it got
        // matches the video it asked for (a timeline-true sanity check).
        "videoDurationMs": fetched.meta.duration_ms,
    })))
}

// ── Capture sessions (M2: extension → daemon) ───────────────────────────

impl From<capture::CaptureError> for ApiError {
    fn from(e: capture::CaptureError) -> Self {
        use capture::CaptureError as CE;
        match e {
            CE::UnknownSession => {
                ApiError::not_found("unknown capture session")
            }
            CE::WriterChanged => ApiError::conflict(e.to_string()),
            CE::NoSubtitles | CE::NoSegments | CE::RateOutOfRange(_) => {
                ApiError::bad_request(e.to_string())
            }
            CE::UnknownTake(_) => ApiError::not_found(e.to_string()),
            CE::NoEnabledTakes => ApiError::bad_request(e.to_string()),
            // Reaching the generic converter with this means a caller other
            // than post_capture_finish (which handles it as a transcript-only
            // fallback plus a warning) hit it — a lost recording is our
            // failure, not the request's.
            CE::Io(_)
            | CE::Ffmpeg { .. }
            | CE::Condense(_)
            | CE::Manifest(_)
            | CE::AllSegmentsLost { .. } => ApiError::internal(e.to_string()),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureStartBody {
    episode_id: String,
    show: Option<String>,
    /// The show's STABLE platform id ("netflix:80209013") when the site has
    /// one. Display names are localized and drift with the profile language;
    /// the library groups by this, name-falling-back where absent.
    show_id: Option<String>,
    title: Option<String>,
    lang: Option<String>,
    /// SV-18: whether the daemon should record audio for this session via its
    /// own browser tap. `None` = a pre-SV-18 extension that records tab audio
    /// itself and POSTs chunks — the tap must NOT also start (double audio).
    audio: Option<bool>,
    /// Browser family hint (`chrome`, `firefox`, …) narrowing the tap's
    /// process match; unknown/absent taps every known browser.
    browser: Option<String>,
}

/// The `audio` object in capture-start (and `audio` string in playback-state)
/// responses, so the extension can surface "recording (no audio)" states.
fn audio_status_json(
    state: &str,
    reason: Option<String>,
    source_app: Option<String>,
) -> serde_json::Value {
    serde_json::json!({ "state": state,
         "reason": reason,
         "sourceApp": source_app })
}

/// The engine's close callback: record final wav sizes into the session
/// manifest. Best-effort — the session may already have finished.
fn segment_close_reporter(
    library_dir: &std::path::Path,
    capture_id: String,
) -> capture_audio::SegmentClosed {
    let manager = capture::CaptureManager::global(library_dir);
    Arc::new(move |segment_id: &str, bytes: u64| {
        if let Err(e) =
            manager.finish_local_segment(&capture_id, segment_id, bytes)
        {
            eprintln!(
                "savi: segment size record failed for \
                 {capture_id}/{segment_id}: {e}"
            );
        }
    })
}

/// Start (or resume) a capture. The `episodeId` is the platform-stable id the
/// extension derives (e.g. `netflix:<videoId>`); `show`/`title` are scraped
/// page metadata. The returned `captureId` is deterministic
/// (`safe(episodeId)`), so re-starting the same episode resumes it.
///
/// Note: `episodeId` here is NOT a library id — it can contain `:` and other
/// characters `valid_id` rejects. We only reject the trivially empty case;
/// `safe()` makes it filesystem-safe for the working dir, and the final
/// library id is derived from the sanitized show/title at finish.
/// The captures the daemon currently has open.
///
/// The daemon is the only authority on this and, until now, the only one that
/// could not be asked. It ends captures unilaterally — the orphan sweeper reaps
/// any session nobody is feeding — so a client's own bookkeeping is a guess
/// that silently rots. The extension's guess rotting is what produced "a savi
/// capture is already running" for a capture that had been finished hours
/// earlier, unrecoverable without closing the tab.
///
/// Read-only, cheap (a lock and a clone), and safe to poll.
async fn get_capture_state(
    State(state): State<Arc<AppState>>,
) -> Json<serde_json::Value> {
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    let active: Vec<serde_json::Value> = manager
        .active_sessions()
        .into_iter()
        .map(|(capture_id, episode_id)| {
            serde_json::json!({ "captureId": capture_id,
             "episodeId": episode_id })
        })
        .collect();
    Json(serde_json::json!({ "active": active }))
}

async fn post_capture_start(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<CaptureStartBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.episode_id.trim().is_empty() {
        return Err(ApiError::bad_request("episodeId is required"));
    }
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    let browser = body.browser.clone();
    let capture_id = tokio::task::spawn_blocking(move || {
        let capture_id = capture::safe(&body.episode_id);
        let lock = episode_store::store_lock(&capture_id);
        let _serialized = lock.lock();
        manager.start_scoped(
            body.episode_id,
            body.show,
            body.show_id,
            body.title,
            body.lang,
            body.audio,
            browser,
            owner,
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("capture start task: {e}")))??;

    // SV-18: arm the daemon's own audio recording when the extension asked
    // for it. The TCC system-audio prompt fires here, at session start.
    // A fresh start is a fresh chance to be heard: whatever we already said
    // about this id recording nothing no longer describes this session.
    state.clear_audio_off_warning(&capture_id);
    let audio = match body.audio {
        None => audio_status_json("legacy", None, None),
        Some(false) => audio_status_json("disabled", None, None),
        Some(true) => {
            let source = (state.tap_factory)(body.browser.as_deref());
            let reporter = segment_close_reporter(
                &state.config.library_dir,
                capture_id.clone(),
            );
            // Takes the tap from whatever held it: this call is a person
            // opening something to watch, and it must outrank a keepalive from
            // a tab they have forgotten about. Without that, a stale session —
            // typically one restored from disk after a daemon restart, whose
            // extension is still sending ops — holds the tap and the episode
            // actually being watched is refused outright.
            match state.audio_engine.start_taking_over(
                &capture_id,
                source,
                reporter,
            ) {
                Ok(()) => {
                    let (_, source_app) =
                        state.audio_engine.status(&capture_id);
                    // The happy path printed NOTHING, so "is it recording, and
                    // off what?" could only be answered by watching wav files
                    // appear in the working dir. `sourceApp` was already in the
                    // response and surfaced nowhere.
                    eprintln!(
                        "savi: capture {capture_id} recording audio from {}",
                        source_app
                            .as_deref()
                            .unwrap_or("(source not yet known)")
                    );
                    // The head of the funnel. `sourceApp` is a process/bundle
                    // id — WHICH app is being tapped, not WHAT is playing in
                    // it — so it stays on the codes-and-numbers side of the
                    // line while answering the first question every silent
                    // capture raises.
                    state.report_event(CaptureEvent {
                        code: "capture_armed".into(),
                        properties: serde_json::json!({
                            "sourceApp": source_app
                        }),
                    });
                    audio_status_json("recording", None, source_app)
                }
                Err(e) => {
                    eprintln!("savi: capture {capture_id} has NO audio — {e}");
                    // A CODE, not `e`: the reason text carries paths and
                    // device names.
                    state.report_event(CaptureEvent {
                        code: "capture_audio_unavailable".into(),
                        properties: serde_json::json!({
                            "reason": capture_error_code(&e.to_string())
                        }),
                    });
                    audio_status_json("unavailable", Some(e.to_string()), None)
                }
            }
        }
    };
    Ok(Json(
        serde_json::json!({ "captureId": capture_id, "audio": audio }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureChunkQuery {
    capture_id: String,
    segment_id: String,
    #[serde(default)]
    media_time_ms: i64,
    #[serde(default = "default_rate")]
    rate: f32,
    // The auth middleware consumes ?token=; tolerate it here too.
    #[allow(dead_code)]
    token: Option<String>,
}

fn default_rate() -> f32 {
    1.0
}

fn capture_writer(
    owner: &EventOwner,
    account: AccountStatus,
) -> capture::CaptureWriter<'_> {
    match (owner.0.as_deref(), account) {
        (Some(owner), _) => capture::CaptureWriter::Verified(owner),
        (_, AccountStatus::Mismatch) => capture::CaptureWriter::Mismatched,
        _ => capture::CaptureWriter::Offline,
    }
}

async fn post_capture_chunk(
    State(state): State<Arc<AppState>>,
    Extension(owner): Extension<EventOwner>,
    Extension(account): Extension<AccountStatus>,
    Query(q): Query<CaptureChunkQuery>,
    body: axum::body::Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    let written = manager.append_chunk_from(
        &q.capture_id,
        &q.segment_id,
        q.media_time_ms,
        q.rate,
        &body,
        capture_writer(&owner, account),
    )?;
    Ok(Json(serde_json::json!({ "bytes": written })))
}

/// `POST /v2/audio/fragment` — bring audio bytes to the current format: a
/// **fragmented** MP4 with an up-front `sidx` index.
///
/// Bytes in, bytes out. Deliberately stateless and episode-agnostic, because
/// the caller is migrating audio that lives in the user's Google Drive and has
/// no local presence at all — and because the daemon must not learn to talk to
/// Drive (it holds no cloud credential and does no outbound I/O). The client
/// downloads, hands the bytes here, and uploads the result back. The
/// credential stays where it belongs and the daemon just runs ffmpeg.
///
/// No re-encode, no quality loss. Input already in the current format
/// (fragmented AND indexed with a `sidx`) is returned untouched, so a re-run
/// costs one structural check. Fragmented input WITHOUT the index — the
/// 0.29.0–0.76.5 format — gets it inserted, bit-preserving (0.76.6); anything
/// else is stream-copy remuxed and then indexed
/// (`condense::fragment_audio_bytes`).
async fn post_audio_fragment(
    body: axum::body::Bytes,
) -> Result<axum::response::Response, ApiError> {
    use axum::response::IntoResponse;
    if body.is_empty() {
        return Err(ApiError::bad_request("empty body"));
    }
    if condense::is_indexed_fragmented_mp4(&body) {
        return Ok(([(axum::http::header::CONTENT_TYPE, "audio/mp4")], body)
            .into_response());
    }
    let out = tokio::task::spawn_blocking(move || {
        condense::fragment_audio_bytes(&body)
    })
    .await
    .map_err(|e| ApiError::internal(format!("fragment task: {e}")))?
    .map_err(|e| ApiError::internal(format!("fragment: {e}")))?;
    Ok(
        ([(axum::http::header::CONTENT_TYPE, "audio/mp4")], out)
            .into_response(),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlaybackStateBody {
    capture_id: String,
    /// Per-capture strictly-increasing batch counter; stale batches are
    /// dropped whole (HTTP reordering / background retries).
    seq: u64,
    ops: Vec<capture_audio::WireSegmentOp>,
}

/// SV-18: playback-state ops from the extension (segment-start/segment-end
/// with media time + rate) — the daemon-recording replacement for the webm
/// chunk stream. Registers segments with the `CaptureManager` (manifest) and
/// forwards the cuts to the audio engine, re-arming a watchdog-stopped tap
/// on the way.
async fn post_capture_playback_state(
    State(state): State<Arc<AppState>>,
    Extension(owner): Extension<EventOwner>,
    Extension(account): Extension<AccountStatus>,
    Json(body): Json<PlaybackStateBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    tokio::task::spawn_blocking(move || {
        // Serialize writer verification and tap operations with a capture
        // restart.
        let lock = episode_store::store_lock(&body.capture_id);
        let _serialized = lock.lock();
        let manager =
            capture::CaptureManager::global(&state.config.library_dir);
        if let Err(error) = manager.authorize_playback_writer(
            &body.capture_id,
            capture_writer(&owner, account),
        ) {
            if !matches!(error, capture::CaptureError::UnknownSession) {
                return Err(error.into());
            }
            // Not an error: the session was finished behind the extension's
            // back (orphan sweep after a long idle, daemon restart). Saying so
            // lets the extension drop its stale bookkeeping and restart the
            // capture — the new take merges with what was already finished.
            return Ok(Json(
                serde_json::json!({ "ok": false, "sessionGone": true }),
            ));
        }
        manager.touch(&body.capture_id);

        // Re-arm whenever the tap SHOULD be live and isn't. Two ways that
        // happens: the inactivity watchdog stopped it during a long pause, or
        // the daemon restarted and the (in-memory) engine lost the session
        // entirely while `reload()` restored it from disk.
        //
        // The second case used to fall through to the "never armed" branch
        // below and report `audio: "off"` for the rest of the session — every
        // later op a silent no-op, the tap never re-armed, while the extension
        // went on showing "recording". Whole stretches of a watched episode
        // reached no take at all. Asking the SESSION (whose audio intent is
        // persisted) instead of the engine is what distinguishes the two.
        //
        // Only when the tap is genuinely IDLE, though. `status(id)` reports
        // "not recording" both when nothing is recording and when a DIFFERENT
        // capture is, so re-arming on it alone meant every still-chattering
        // session tried to seize the tap from whichever one actually had it —
        // each keepalive a fresh attempt, several a minute. Whoever spoke first
        // won, and after a daemon restart that is usually a tab from the last
        // session rather than the episode being watched now. An explicit
        // `capture/start` is the way to take the tap (see `start_taking_over`);
        // a keepalive is not.
        if state.audio_engine.live_capture_id().is_none() {
            if let Some(hint) = manager.audio_hint(&body.capture_id) {
                let source = (state.tap_factory)(hint.as_deref());
                let reporter = segment_close_reporter(
                    &state.config.library_dir,
                    body.capture_id.clone(),
                );
                if let Err(e) =
                    state.audio_engine.start(&body.capture_id, source, reporter)
                {
                    eprintln!(
                        "savi: audio re-arm failed for {}: {e}",
                        body.capture_id
                    );
                }
            }
        }

        // Audio was never armed for this session (disabled / legacy / tap
        // unavailable): accept the ops as a no-op — no phantom segments in the
        // manifest — so the extension's send loop needs no special-casing.
        //
        // Accepting them is right; doing it SILENTLY was not. For a
        // subtitles-only session this is the intended outcome. For a session
        // that asked to record, it means every segment op for the rest of the
        // episode vanishes here while the extension goes on showing "capturing
        // episode" — a whole watched episode reaching no take at all, with the
        // only trace a working dir that finishes empty. So say which of the two
        // this is: in the response, so the client can act on it, and once
        // through the warning channel, so it reaches stderr and analytics
        // without one dead tap flooding either.
        if !state.audio_engine.status(&body.capture_id).0 {
            let requested = manager.audio_hint(&body.capture_id).is_some();
            if requested && state.note_audio_off_once(&body.capture_id) {
                state.report_warning(CaptureWarning {
                code: "audio_requested_but_off".into(),
                message: format!(
                    "\"{}\": audio recording was requested but no tap is live \
                     — segment ops are being \
                     discarded and this session will finish with subtitles \
                      only.",
                    body.capture_id
                ),
                properties: serde_json::json!({ "captureId": body.capture_id }),
            });
            }
            return Ok(Json(serde_json::json!({
                "ok": true,
                "staleSeq": false,
                "audio": "off",
                "audioRequested": requested,
            })));
        }

        // Register segment files up front (idempotent on segmentId), so even
        // ops the engine drops as stale never invent unregistered paths.
        //
        // Ids are namespaced by the session's resume generation: the client
        // renumbers from `s0` on every `capture/start`, but the captureId is
        // deterministic, so without this a re-entered episode's `s0` collides
        // with the previous run's — same wav (truncated away) and the previous
        // run's media time, which files the new audio under minutes already
        // covered.
        let mut engine_ops = Vec::with_capacity(body.ops.len());
        for op in &body.ops {
            match op {
                capture_audio::WireSegmentOp::Start { segment } => {
                    let (key, path) = manager.begin_local_segment(
                        &body.capture_id,
                        &segment.segment_id,
                        segment.media_time_ms,
                        segment.rate,
                    )?;
                    // One line per segment opened — a few dozen an episode.
                    // Behind SAVI_VERBOSE: indispensable while proving the tap
                    // records at all, noise once it demonstrably does. The
                    // once-per-capture "recording audio from …" and "stored as
                    // …" lines stay on, so the default log still answers
                    // whether a capture worked.
                    if verbose_logging() {
                        eprintln!(
                            "savi: capture {} opening segment {key} at {}ms",
                            body.capture_id, segment.media_time_ms
                        );
                    }
                    engine_ops.push(capture_audio::EngineOp::Begin {
                        segment_id: key,
                        path,
                    });
                }
                capture_audio::WireSegmentOp::End => {
                    engine_ops.push(capture_audio::EngineOp::End)
                }
            }
        }

        let outcome = state.audio_engine.apply_ops(
            &body.capture_id,
            body.seq,
            engine_ops,
        );
        // What is ACTUALLY being recorded, so the client can notice that a
        // segment it believes open was closed underneath it (liveness timeout,
        // refused re-open) and cut a fresh one at the live playhead. Read after
        // applying, but the engine consumes commands on its own thread — so
        // this can still lag by a poll for ops in THIS batch. The client only
        // acts on it for keepalives (a segment it asserted seconds ago), which
        // is never in doubt.
        //
        // Reported in the CLIENT's numbering, not the namespaced key: the
        // client compares this against its own `segmentId`, so answering
        // `g2-s0` to a client that said `s0` would be a permanent mismatch — it
        // would re-anchor, mismatch again, and shred the capture into
        // fragments.
        let open = state
            .audio_engine
            .open_segment(&body.capture_id)
            .map(|key| manager.client_segment_id(&body.capture_id, &key));
        Ok(Json(serde_json::json!({
            "ok": outcome.applied,
            "staleSeq": !outcome.applied,
            "audio": if outcome.recording { "recording" } else { "idle" },
            "openSegment": open,
        })))
    })
    .await
    .map_err(|e| ApiError::internal(format!("playback task: {e}")))?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureSubtitlesBody {
    capture_id: String,
    content: String,
    format: String,
}

async fn post_capture_subtitles(
    State(state): State<Arc<AppState>>,
    Extension(owner): Extension<EventOwner>,
    Extension(account): Extension<AccountStatus>,
    Json(body): Json<CaptureSubtitlesBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let format = match body.format.as_str() {
        "srt" | "vtt" => body.format,
        other => {
            return Err(ApiError::bad_request(format!(
                "unsupported format '{other}'"
            )))
        }
    };
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    manager.set_subtitles_from(
        &body.capture_id,
        body.content,
        format,
        capture_writer(&owner, account),
    )?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EpisodeTranscriptBody {
    episode_id: String,
    content: String,
    #[serde(default)]
    format: Option<String>,
}

/// Store an episode's FULL subtitle track without a capture/recording session,
/// so the episode-gist (whole-episode context for the scene lens) works even
/// when the user only hover-mines. The extension sends `currentSubtitles()`
/// once per episode; we write it where [`episode_transcript`] reads from
/// (`.episodes/<captureId>/subtitles.<fmt>`). Idempotent: re-sending the same
/// track overwrites with identical bytes (so the gist cache key is unchanged).
/// A captured track may only be replaced by its verified sync owner.
async fn post_episode_transcript(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<EpisodeTranscriptBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.episode_id.trim().is_empty() {
        return Err(ApiError::bad_request("episodeId required"));
    }
    if body.content.trim().is_empty() {
        return Err(ApiError::bad_request("content required"));
    }
    // Allowlist the extension (path component) so a hostile `format` can't
    // escape the episode directory.
    let ext = match body.format.as_deref() {
        Some("vtt") => "vtt",
        Some("ass") => "ass",
        _ => "srt",
    };
    let library = state.config.library_dir.clone();
    let capture_id = capture::safe(&body.episode_id);
    tokio::task::spawn_blocking(move || {
        write_capture_transcript(
            &library,
            &capture_id,
            &body.content,
            ext,
            owner.as_deref(),
            false,
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("transcript task: {e}")))??;
    Ok(Json(serde_json::json!({ "ok": true })))
}

fn write_capture_transcript(
    library: &std::path::Path,
    capture_id: &str,
    content: &str,
    ext: &str,
    owner: Option<&str>,
    preserve_finished_capture: bool,
) -> Result<Option<PathBuf>, ApiError> {
    let lock = episode_store::store_lock(capture_id);
    let _serialized = lock.lock();
    let store = episode_store::EpisodeStore::open(library, capture_id)?;
    let dir = library.join(".episodes").join(capture_id);
    let separate = match require_recording_writer(store.as_ref(), owner) {
        Ok(()) => None,
        Err(_) if preserve_finished_capture => Some(
            library
                .join(".local-transcripts")
                .join(capture_id)
                .join(format!("{}.{ext}", uuid::Uuid::new_v4())),
        ),
        Err(error) => return Err(error),
    };
    let path = separate
        .clone()
        .unwrap_or_else(|| dir.join(format!("subtitles.{ext}")));
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            ApiError::internal(format!("transcript directory: {e}"))
        })?;
    }
    std::fs::write(path, content)
        .map_err(|e| ApiError::internal(format!("write transcript: {e}")))?;
    Ok(separate)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureFinishBody {
    capture_id: String,
}

async fn post_capture_finish(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CaptureFinishBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    finish_capture_session(&state, &body.capture_id)
        .await
        .map(Json)
}

/// Finish one capture session — the shared body of `POST /v2/capture/finish`
/// and the orphan sweeper.
async fn finish_capture_session(
    state: &Arc<AppState>,
    capture_id: &str,
) -> Result<serde_json::Value, ApiError> {
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    // Close any open wav segment (reporting its size) before the stitcher
    // measures the files.
    state.audio_engine.stop(capture_id);
    let (session, finish_permit) = manager.take_for_finish(capture_id)?;

    // SV-18: audio-less sessions (toggle off, tap unavailable, or nothing
    // captured) finish as TRANSCRIPT-ONLY: the subtitle track is stored where
    // the episode-gist reads it, encounters/synthesis still work, and no
    // silent fake episode is created. Keep what the fallback needs — the
    // session itself is consumed by finish_session.
    let transcript_owner = session.sync_owner.clone();
    let transcript = session.subtitles.clone();
    // Whether this capture was SUPPOSED to record. A transcript-only finish is
    // the intended outcome for a subtitles-only session and a failure for this
    // one, and the client called both of them "episode saved".
    let audio_requested = session.audio == Some(true);
    let episode_id = session.episode_id.clone();
    let session_dir = session.dir.clone();
    // What a failure dialog calls this capture. Title over id: the id can be a
    // platform number ("netflix_80220473") or, on bad days, a placeholder — and
    // an unnamed fault gets pinned on whatever episode the user touched last.
    let display_name =
        session.title.clone().unwrap_or_else(|| episode_id.clone());

    // DETACHED, and that is the whole point of this function's shape.
    //
    // Everything below — reclaiming the working dir, logging the outcome, the
    // analytics event, the failure marker — used to sit after
    // `spawn_blocking(...).await` in the request handler. A blocking task
    // cannot be cancelled, so when axum dropped the handler (client gone) the
    // stitch still ran to completion and wrote its take.m4a, and then NONE of
    // the bookkeeping happened: the session was already removed from the
    // manager, the working directory was never reclaimed, and not one line was
    // printed. A real 45-minute capture was found in exactly that state — 76
    // wav files and 106 MB of audio still in `.capture/`, the app reporting
    // nothing at all.
    //
    // The client is an MV3 service worker; the browser tears it down on its own
    // schedule and a condense over dozens of segments outlives it. So this is
    // not a rare race — it is what a long episode does. `tokio::spawn` keeps
    // the work AND its bookkeeping alive independently of whoever asked for it;
    // the await below only decides whether anyone is still there to hear the
    // answer.
    let state = state.clone();
    let owned_id = capture_id.to_string();
    tokio::spawn(async move {
        // Keep the exact pending-finish count alive through transcript fallback
        // and cleanup, not merely through the audio stitch attempt.
        let _finish_permit = finish_permit;
        let capture_id: &str = &owned_id;
        let manager =
            capture::CaptureManager::global(&state.config.library_dir);
        let library = state.config.library_dir.clone();
        let result = tokio::task::spawn_blocking(move || {
            capture::finish_session_and_reclaim(session, &library, manager)
        })
        .await
        .map_err(|e| ApiError::internal(format!("capture task: {e}")))?;
        match result {
            Ok(output) => {
                // The outcome, on the one path that had nothing to say about
                // itself. Arming the tap and opening each segment are logged; a
                // finish printed only when it FAILED, so "did the episode
                // actually land in the library?" could be answered only by
                // listing `.episodes` or re-reading the response the client
                // already threw away. It is the last question a capture raises
                // and was the only one with no answer in the log.
                eprintln!(
                    "savi: capture {capture_id} stored as \"{}\" — {} \
                         segment(s), {} line(s), {:.1} min kept of {:.1} min \
                         covered",
                    output.library_id,
                    output.segments_stitched,
                    output.condense.total_lines,
                    output.condense.kept_duration_ms as f64 / 60_000.0,
                    output.covered_ms as f64 / 60_000.0,
                );
                // The same moment, counted. Note what is NOT here:
                // `library_id`, which the line above prints and which is an
                // episode title.
                state.report_event(CaptureEvent {
                    code: "capture_stored".into(),
                    properties: serde_json::json!({
                        "segments": output.segments_stitched,
                        "lines": output.condense.total_lines,
                        "keptMs": output.condense.kept_duration_ms,
                        "coveredMs": output.covered_ms,
                    }),
                });
                // The 42 KB-stub check: a finish whose kept audio is absurd for
                // what was watched succeeded MECHANICALLY while failing the
                // user. Say so everywhere the numbers travel — stderr, the
                // analytics relay, and the finish response (so the extension's
                // console names it in the browser where the user actually is).
                let suspicious = capture::suspicious_condense(
                    output.covered_ms,
                    output.condense.kept_duration_ms,
                    output.condense.total_lines,
                );
                if let Some(why) = &suspicious {
                    state.report_warning(CaptureWarning {
                        code: "condense_suspicious".into(),
                        message: format!("\"{display_name}\": {why}"),
                        properties: serde_json::json!({
                            "coveredMs": output.covered_ms,
                            "keptMs": output.condense.kept_duration_ms,
                            "totalLines": output.condense.total_lines,
                        }),
                    });
                }
                Ok(serde_json::json!({
                    // Relative library id `<show>/<episode>` — what the library
                    // API now addresses this episode by (not the flat file
                    // stem).
                    "episodeId": output.library_id,
                    "segmentsStitched": output.segments_stitched,
                    "totalLines": output.condense.total_lines,
                    "keptDurationMs": output.condense.kept_duration_ms,
                    "coveredMs": output.covered_ms,
                    "condenseWarning": suspicious,
                }))
            }
            Err(
                no_audio @ (capture::CaptureError::NoSegments
                | capture::CaptureError::AllSegmentsLost { .. }),
            ) => {
                // Two very different reasons to have no audio to stitch, one
                // outcome: keep the transcript. `NoSegments` is the expected
                // quiet case (recording off / tap unavailable).
                // `AllSegmentsLost` is the user having recorded with audio ON
                // and every segment being gone — the end of a watch session is
                // the worst place to say nothing, so it goes through the
                // warning channel (stderr + analytics + the finish response the
                // extension console prints) before we fall back. Before this,
                // both landed here identically, and several dogfood captures
                // lost all their audio to a mid-capture daemon restart with the
                // only trace being ffmpeg lines in a log.
                let audio_lost = match &no_audio {
                    capture::CaptureError::AllSegmentsLost {
                        announced,
                        missing,
                        unreadable,
                        silent,
                    } => {
                        // `silent` gets its own sentence rather than a count in
                        // a list, because it points somewhere else entirely:
                        // the files were fine and empty, so the thing that
                        // failed is the tap, and "unreadable" sent at least one
                        // reader off to audit the wav writer instead.
                        let why =
                            if *silent > 0 && *missing == 0 && *unreadable == 0
                            {
                                format!(
                                "recorded {announced} audio segment(s) and \
                                 kept none — every one was EMPTY, \
                                 meaning the tap captured no audio at all for \
                                  this session (not a damaged file). \
                                 Check which source app the tap matched; the \
                                  capture start line names it. \
                                 The transcript was kept."
                            )
                            } else {
                                format!(
                                "recorded {announced} audio segment(s) and \
                                 kept none — {silent} empty (the tap \
                                 captured nothing), {missing} missing on disk, \
                                  {unreadable} unreadable. \
                                 Audio for this session is lost; the \
                                  transcript was kept."
                            )
                            };
                        state.report_warning(CaptureWarning {
                            code: "all_segments_lost".into(),
                            message: format!("\"{display_name}\": {why}"),
                            properties: serde_json::json!({
                                "announced": announced,
                                "missing": missing,
                                "unreadable": unreadable,
                                "silent": silent,
                            }),
                        });
                        Some(why)
                    }
                    _ => None,
                };
                let (content, format) = transcript.ok_or_else(|| {
                    ApiError::bad_request(
                        "capture has no subtitles and no \
                         audio segments",
                    )
                })?;
                let ext = match format.as_str() {
                    "vtt" => "vtt",
                    _ => "srt",
                };
                let total_lines = crate::condense::parse_subtitles(&content)
                    .map(|l| l.len())
                    .unwrap_or(0);
                let library = state.config.library_dir.clone();
                let transcript_id = capture::safe(&episode_id);
                let working_dir = session_dir.clone();
                let finish_id = owned_id.clone();
                let local_transcript = tokio::task::spawn_blocking(move || {
                    let local_transcript = write_capture_transcript(
                        &library,
                        &transcript_id,
                        &content,
                        ext,
                        transcript_owner.as_deref(),
                        true,
                    )?;
                    capture::reclaim_working_dir(
                        &manager,
                        &finish_id,
                        &working_dir,
                    );
                    Ok::<_, ApiError>(local_transcript)
                })
                .await
                .map_err(|e| {
                    ApiError::internal(format!("transcript task: {e}"))
                })??;
                eprintln!(
                    "savi: capture {capture_id} stored SUBTITLES ONLY — \
                         {total_lines} line(s), no audio episode{}",
                    if audio_requested {
                        " (audio was requested and none was \
                         recorded)"
                    } else {
                        ""
                    }
                );
                // `audioRequested` is the whole point: false is a mode, true is
                // a watched episode that produced no take. Without this the two
                // are one number and the failure is uncountable.
                state.report_event(CaptureEvent {
                    code: "capture_stored_subtitles_only".into(),
                    properties: serde_json::json!({
                        "lines": total_lines,
                        "audioRequested": audio_requested,
                        "audioLost": audio_lost.is_some(),
                    }),
                });
                let mut result = serde_json::json!({
                    "transcriptOnly": true,
                    "totalLines": total_lines,
                    // Present only when audio was recorded and lost — the
                    // extension console names it where the user actually is.
                    "audioLost": audio_lost,
                    // Whether audio was asked for at all. `true` here means the
                    // session recorded nothing it was told to record: not a
                    // save.
                    "audioRequested": audio_requested,
                });
                if let Some(path) = local_transcript {
                    result["localTranscriptPath"] = serde_json::json!(path);
                }
                Ok(result)
            }
            Err(e) => {
                // The end of a watch session is the worst place to fail
                // quietly: the recording is over, the episode is not in the
                // library, and the only signal is a toast in a browser tab the
                // user has probably already closed. Stitching writes the take
                // and the deliverable, so a full disk lands here as readily as
                // it does mid-capture.
                //
                // The marker keeps this failure from RECURRING: without it,
                // reload resurrects the session on every daemon start and the
                // orphan sweeper re-runs this same finish — same failure, same
                // dialog — 90 idle minutes later, indefinitely.
                capture::record_finish_failure(&session_dir, &e.to_string());
                eprintln!("savi: capture {capture_id} finish failed: {e}");
                let detail = capture::finish_failure_message(&e);
                state.report_fault(CaptureFault {
                    code: "finish_failed".into(),
                    title: format!("Savi couldn't save \"{display_name}\""),
                    detail: detail.clone(),
                });
                let mut error = ApiError::from(e);
                error.message = detail;
                Err(error)
            }
        }
    })
    .await
    .map_err(|e| ApiError::internal(format!("capture task: {e}")))?
}

/// How long a capture session may sit with no activity (no ops, chunks,
/// subtitles, or watched lines) before the sweeper finishes it. Real watching
/// produces a heartbeat every few seconds; this only ever fires when the
/// browser went away without finishing (quit/crash/sleep). Generous, so a
/// long dinner-break pause never trips it — and even if it did, the
/// extension's sessionGone handling restarts the capture and the takes merge.
const ORPHAN_IDLE: std::time::Duration =
    std::time::Duration::from_secs(90 * 60);
const ORPHAN_SWEEP_EVERY: std::time::Duration =
    std::time::Duration::from_secs(5 * 60);

/// Finish every capture session idle for at least `idle_for`. Best-effort:
/// a session that can't finish (e.g. empty — no subtitles, no segments) is
/// still removed from the registry, so a dead session can never block audio
/// sync forever; its working dir stays on disk for a future resume.
async fn sweep_orphan_captures(
    state: &Arc<AppState>,
    idle_for: std::time::Duration,
) {
    let manager = capture::CaptureManager::global(&state.config.library_dir);
    for capture_id in manager.idle_ids(idle_for) {
        match finish_capture_session(state, &capture_id).await {
            Ok(result) => {
                eprintln!(
                    "savi: auto-finished idle capture '{capture_id}': {result}"
                );
            }
            Err(e) => {
                eprintln!(
                    "savi: idle capture '{capture_id}' could not finish \
                     ({e:?}) — session released"
                );
            }
        }
    }
}

// ── Takes (multi-capture accumulator dashboard) ──────────────────────────

/// A take id is a single safe path component (e.g. `take-0001`).
fn valid_take_id(take_id: &str) -> bool {
    !take_id.is_empty()
        && take_id.len() <= 64
        && take_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Resolve the take store backing a deliverable id (`<show>/<episode>`).
fn find_store(
    state: &AppState,
    id: &str,
) -> Result<episode_store::EpisodeStore, ApiError> {
    if !valid_id(id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    episode_store::EpisodeStore::find_by_library_id(
        &state.config.library_dir,
        id,
    )?
    .ok_or_else(|| {
        ApiError::not_found(format!("episode '{id}' has no take store"))
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TakeView {
    take_id: String,
    created_at_ms: i64,
    duration_ms: i64,
    covered_ranges: Vec<(i64, i64)>,
    enabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TakesResponse {
    library_id: String,
    /// Furthest media-time any take reaches — the natural width for a
    /// coverage bar in the dashboard.
    episode_max_ms: i64,
    takes: Vec<TakeView>,
}

/// List an episode's takes (priority order) with coverage + enabled state.
async fn get_takes(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<TakesResponse>, ApiError> {
    let store = find_store(&state, &id)?;
    let takes = store.takes()?;
    let episode_max_ms = takes.iter().map(|t| t.duration_ms).max().unwrap_or(0);
    let views = takes
        .into_iter()
        .map(|t| TakeView {
            take_id: t.take_id,
            created_at_ms: t.created_at_ms,
            duration_ms: t.duration_ms,
            covered_ranges: t.covered_ranges,
            enabled: t.enabled,
        })
        .collect();
    Ok(Json(TakesResponse {
        library_id: store.library_id().to_string(),
        episode_max_ms,
        takes: views,
    }))
}

/// Serve one take's media-time-true audio (Range-aware, like episode audio)
/// so the dashboard can preview a take before choosing.
async fn get_take_audio(
    State(state): State<Arc<AppState>>,
    Path((id, take_id)): Path<(String, String)>,
    req: Request,
) -> Result<Response, ApiError> {
    if !valid_take_id(&take_id) {
        return Err(ApiError::bad_request("invalid take id"));
    }
    let store = find_store(&state, &id)?;
    let path = store.take_audio_path(&take_id);
    if !path.exists() {
        return Err(ApiError::not_found(format!("take '{take_id}' not found")));
    }
    let res = ServeFile::new_with_mime(path, &m4a_mime())
        .oneshot(req)
        .await
        .map_err(|e| ApiError::internal(format!("serve take audio: {e}")))?;
    Ok(res.into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelectTakesBody {
    /// New priority order (permutation of the existing take ids); index 0
    /// wins overlaps.
    order: Option<Vec<String>>,
    /// Per-take enable flags to apply.
    enabled: Option<HashMap<String, bool>>,
}

/// Apply a selection (reorder + enable/disable), then rebuild the condensed
/// deliverable. Rejected if it would leave no enabled take.
async fn post_select_takes(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<SelectTakesBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let store = find_store(&state, &id)?;
    mutate_and_rebuild(store, state.config.library_dir.clone(), move |store| {
        if let Some(order) = body.order {
            store.set_order(order)?;
        }
        if let Some(enabled) = body.enabled {
            for (take_id, on) in enabled {
                store.set_enabled(&take_id, on)?;
            }
        }
        if !store.takes()?.iter().any(|t| t.enabled) {
            return Err(ApiError::bad_request(
                "at least one take must stay enabled",
            ));
        }
        Ok(())
    })
    .await
}

/// Delete a take, then rebuild. Refuses to remove the only take, or the last
/// enabled take.
async fn delete_take(
    State(state): State<Arc<AppState>>,
    Path((id, take_id)): Path<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_take_id(&take_id) {
        return Err(ApiError::bad_request("invalid take id"));
    }
    let store = find_store(&state, &id)?;
    mutate_and_rebuild(store, state.config.library_dir.clone(), move |store| {
        // Counted from the record as re-read under the lock, not from the one
        // the handler saw: a finish that landed in between adds a take, and
        // "this is the only one" must not be decided from a stale list.
        let remaining: Vec<_> = store
            .takes()?
            .into_iter()
            .filter(|t| t.take_id != take_id)
            .collect();
        if remaining.is_empty() {
            return Err(ApiError::bad_request("can't delete the only take"));
        }
        if !remaining.iter().any(|t| t.enabled) {
            return Err(ApiError::bad_request(
                "enable another take before deleting the last enabled one",
            ));
        }
        store.delete_take(&take_id)?;
        Ok(())
    })
    .await
}

/// The closure `mutate_and_rebuild` takes, named so its bound fits on a line.
/// A blanket impl rather than an alias, because `trait_alias` is unstable.
trait Mutation:
    FnOnce(&mut episode_store::EpisodeStore) -> Result<(), ApiError>
    + Send
    + 'static
{
}
impl<T> Mutation for T where
    T: FnOnce(&mut episode_store::EpisodeStore) -> Result<(), ApiError>
        + Send
        + 'static
{
}

/// Apply a dashboard edit to a take store and rebuild the deliverable — off
/// the request thread, and both under the store's lock.
///
/// `store` is used only to address the store; the record `mutate` sees is
/// RE-READ from disk once the lock is held. That matters because a finish of
/// the same episode can land between the handler's `find_store` and this
/// call — a finish runs detached and outlives its capture session by the
/// length of a condense — and a reorder written from the earlier snapshot
/// would drop the take it appended. See [`episode_store::store_lock`].
async fn mutate_and_rebuild(
    store: episode_store::EpisodeStore,
    library: PathBuf,
    mutate: impl Mutation,
) -> Result<Json<serde_json::Value>, ApiError> {
    let capture_id = store.capture_id().to_string();
    let out = tokio::task::spawn_blocking(
        move || -> Result<condense::CondenseOutput, ApiError> {
            let lock = episode_store::store_lock(&capture_id);
            let _serialized = lock.lock();
            let mut store =
                episode_store::EpisodeStore::open(&library, &capture_id)?
                    .ok_or_else(|| {
                        ApiError::not_found(format!(
                            "no take store for '{capture_id}'"
                        ))
                    })?;
            mutate(&mut store)?;
            Ok(episode_store::rebuild_deliverable(&store, &library)?)
        },
    )
    .await
    .map_err(|e| ApiError::internal(format!("rebuild task: {e}")))??;
    Ok(Json(serde_json::json!({
        "ok": true,
        "totalLines": out.total_lines,
        "keptDurationMs": out.kept_duration_ms,
    })))
}

// ── Anki ─────────────────────────────────────────────────────────────────

async fn get_anki_decks(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let url = state.config.anki_url.clone();
    let decks =
        tokio::task::spawn_blocking(move || anki_client::deck_names(&url))
            .await
            .map_err(|e| ApiError::internal(format!("anki task: {e}")))?
            .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;
    Ok(Json(serde_json::json!({ "decks": decks })))
}

#[derive(Deserialize)]
struct AnkiKnowledgeQuery {
    lang: String,
}

static ANKI_KNOWLEDGE_LOCK: tokio::sync::Mutex<()> =
    tokio::sync::Mutex::const_new(());

async fn get_anki_knowledge(
    State(state): State<Arc<AppState>>,
    Query(query): Query<AnkiKnowledgeQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if normalize_lang(&query.lang) != "ja" {
        return Err(ApiError::bad_request(
            "Automatic Anki evidence currently supports Japanese only",
        ));
    }
    let _guard = ANKI_KNOWLEDGE_LOCK.lock().await;
    let analyzer = state.analyzer(&query.lang)?;
    let lang = query.lang;
    let url = state.config.anki_url.clone();
    let snapshot = tokio::task::spawn_blocking(move || {
        let (notes, cards) = anki_client::fetch_collection(&url)?;
        Ok::<_, String>(crate::anki::build_knowledge_snapshot(
            &lang,
            savi_core::event::now_ms(),
            &notes,
            &cards,
            |text| {
                analyzer
                    .reportable_lemmas(text)
                    .into_iter()
                    .map(|token| token.lemma)
                    .collect()
            },
        ))
    })
    .await
    .map_err(|e| ApiError::internal(format!("anki task: {e}")))?
    .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;
    Ok(Json(serde_json::to_value(snapshot).unwrap()))
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AnkiImportBody {
    lang: String,
    deck: String,
    word_field: String,
    /// Sentence-aware: seed every content word in the field (for
    /// sentence-mining decks), not just the first.
    #[serde(default)]
    seed_all_words: bool,
}

async fn post_anki_import(
    State(state): State<Arc<AppState>>,
    Json(body): Json<AnkiImportBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let analyzer = state.analyzer(&body.lang)?;
    let url = state.config.anki_url.clone();
    let deck = body.deck.clone();
    let (notes, cards) = tokio::task::spawn_blocking(move || {
        anki_client::fetch_deck(&url, &deck)
    })
    .await
    .map_err(|e| ApiError::internal(format!("anki task: {e}")))?
    .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;

    let spec = crate::anki::ImportSpec {
        lang: body.lang.clone(),
        deck: body.deck.clone(),
        word_field: body.word_field.clone(),
        seed_all_words: body.seed_all_words,
    };
    let lemmatize = |cleaned: &str| {
        analyzer
            .reportable_lemmas(cleaned)
            .into_iter()
            .map(|t| t.lemma)
            .collect::<Vec<_>>()
    };
    let outcome =
        crate::anki::build_seed_events(&spec, &notes, &cards, lemmatize);

    let store = state.store.lock().unwrap();
    let inserted = crate::anki::apply_seed(&store, &outcome.events)?;
    Ok(Json(
        serde_json::json!({ "report": outcome.report, "inserted": inserted }),
    ))
}

// ── Anki: mine a subtitle line → card ────────────────────────────────────
//
// The reverse of import: turn the word under the cursor into a new Anki note,
// enriched with the line's audio clipped straight from the captured episode.
// The daemon owns the audio + the per-line time map, so it does the whole job
// (clip + AnkiConnect write) — the extension just sends the line + term.

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnkiMineBody {
    /// Platform-stable episode id (same value the capture used), so the daemon
    /// can find the episode's audio + per-line windows.
    episode_id: String,
    /// The subtitle line as shown on screen — used to locate the captured line
    /// (and its audio window), and the card front when no capture exists yet.
    line_text: String,
    /// The inflected surface (the token under the cursor) to bold in the
    /// sentence. Optional — falls back to `term`.
    #[serde(default)]
    surface: Option<String>,
    /// Headword to define: the dictionary form when the analyzer supplied one,
    /// else the surface.
    term: String,
    #[serde(default)]
    reading: Option<String>,
    /// JPEG screenshot of the current video frame (base64, no `data:` prefix),
    /// captured by the extension and stored as Anki media. Optional.
    #[serde(default)]
    image_base64: Option<String>,
    /// Target deck; defaults to "savi".
    #[serde(default)]
    deck: Option<String>,
}

async fn post_anki_mine(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Json(body): Json<AnkiMineBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let anki_url = state.config.anki_url.clone();
    let library_dir = state.config.library_dir.clone();
    let cloud_url = state.config.cloud_url.clone();
    let deck = body.deck.clone().unwrap_or_else(|| "savi".to_string());
    // The captured episode (audio + per-line windows) may not exist yet — a
    // user can mine a definition before ever recording. Missing → text-only
    // card. The extension sends the platform id (`netflix:<videoId>`), but the
    // stitched deliverable lives under `<show>/<ep>` — translate via the
    // capture's episode.json so mining finds the audio + per-line timings.
    let resolved_id = resolve_library_id(&library_dir, &body.episode_id);
    let sidecar = state.load_sidecar(&resolved_id).ok();
    let audio_path = state.read_audio_path(&resolved_id);
    // The JP analyzer drives the furigana reading line — best-effort.
    let analyzer = state.analyzer("ja").ok();

    let outcome = tokio::task::spawn_blocking(move || {
        let cloud = enrichment::Cloud {
            base_url: &cloud_url,
            jwt: &jwt,
        };
        mine_line_blocking(MineArgs {
            anki_url: &anki_url,
            library_dir: &library_dir,
            cloud: &cloud,
            audio_path: &audio_path,
            episode_id: &body.episode_id,
            sidecar: sidecar.as_ref(),
            analyzer: analyzer.as_deref(),
            line_text: &body.line_text,
            surface: body.surface.as_deref(),
            term: &body.term,
            reading: body.reading.as_deref(),
            image_base64: body.image_base64.as_deref(),
            deck: &deck,
        })
    })
    .await
    .map_err(|e| ApiError::internal(format!("mine task: {e}")))?
    .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;

    Ok(Json(serde_json::json!({
        "ok": true,
        "noteId": outcome.note_id,
        "hadAudio": outcome.had_audio,
        "hadImage": outcome.had_image,
        "enriched": outcome.enriched,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewCardBody {
    #[serde(default)]
    enrich: bool,
    #[serde(default)]
    prompt_only: bool,
    #[serde(default)]
    default_prompt: bool,
    prompt: Option<String>,
    instructions: Option<String>,
    episode_id: String,
    line_text: String,
    term: String,
    #[serde(default)]
    context: Vec<String>,
}

async fn post_review_card(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Json(body): Json<ReviewCardBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&body.episode_id)
        || body.term.trim().is_empty()
        || body.term.len() > 500
        || body.line_text.len() > 12000
        || body.context.len() > 20
        || body.context.iter().any(|line| line.len() > 4000)
    {
        return Err(ApiError::bad_request("Review card is too large"));
    }
    if body.prompt.is_some() {
        return Err(ApiError::bad_request(
            "The full prompt is read-only. Edit teaching preferences instead.",
        ));
    }
    if let Some(instructions) = &body.instructions {
        review_prompt::validate(instructions).map_err(ApiError::bad_request)?;
        if body.enrich && jwt.is_empty() {
            return Err(ApiError::bad_request("Sign in to regenerate"));
        }
    }
    type Prepared = Result<serde_json::Value, String>;
    let result = tokio::task::spawn_blocking(move || -> Prepared {
        let saved_path = review_prompt::path(
            &state.config.library_dir,
            &jwt,
            &body.episode_id,
            &body.term,
            &body.line_text,
        );
        if body.instructions.is_none() && !body.default_prompt {
            let saved = saved_path.as_deref().and_then(review_prompt::load);
            if let Some(saved) = saved {
                return Ok(saved);
            }
        }
        // An exact existing card keeps the learner's own explanations and
        // captured media.
        if !body.prompt_only && body.instructions.is_none() {
            if let Some(saved) = anki_client::saved_review_card(
                &state.config.anki_url,
                &body.line_text,
                &body.term,
                &body.episode_id,
            ) {
                return Ok(saved);
            }
        }
        let roots = library_sources::roots(&state.config.library_dir);
        let source = roots.into_iter().find_map(|root| {
            let id = resolve_library_id(&root, &body.episode_id);
            // `valid_id` FIRST, and not as one `&&` operand among three: it is
            // the path-traversal guard, and `id` comes from the request body.
            // Binding the two `is_file()` probes to locals first (which is
            // what I did while wrapping this line) made them run on a path
            // built from an unvalidated id — an existence oracle for anything
            // on disk, gated only afterwards.
            if !valid_id(&id) {
                return None;
            }
            let has_sidecar = root.join(format!("{id}.sidecar.json")).is_file();
            let has_audio = root.join(format!("{id}.m4a")).is_file();
            (has_sidecar && has_audio).then_some((root, id))
        });
        let sidecar = source
            .as_ref()
            .and_then(|(root, id)| {
                std::fs::read(root.join(format!("{id}.sidecar.json"))).ok()
            })
            .and_then(|raw| serde_json::from_slice::<Sidecar>(&raw).ok());
        let wanted = normalize_ws(&body.line_text);
        let matched = sidecar.as_ref().and_then(|s| {
            s.lines.iter().position(|l| normalize_ws(&l.text) == wanted)
        });
        let (prev, next) = match (sidecar.as_ref(), matched) {
            (Some(s), Some(i)) => (
                s.lines[i.saturating_sub(6)..i]
                    .iter()
                    .map(|l| l.text.clone())
                    .collect(),
                s.lines[i + 1..(i + 7).min(s.lines.len())]
                    .iter()
                    .map(|l| l.text.clone())
                    .collect(),
            ),
            _ => (body.context.clone(), Vec::new()),
        };
        let want_ai = body.enrich && body.instructions.is_none();
        let cloud = enrichment::Cloud {
            base_url: &state.config.cloud_url,
            jwt: if want_ai { &jwt } else { "" },
        };
        let analyzer = state.analyzer("ja").ok();
        let audio_path = source
            .as_ref()
            .map(|(root, id)| root.join(format!("{id}.m4a")))
            .unwrap_or_default();
        let args = MineArgs {
            anki_url: &state.config.anki_url,
            library_dir: &state.config.library_dir,
            cloud: &cloud,
            audio_path: &audio_path,
            episode_id: &body.episode_id,
            sidecar: sidecar.as_ref(),
            analyzer: analyzer.as_deref(),
            line_text: &body.line_text,
            surface: Some(&body.term),
            term: &body.term,
            reading: None,
            image_base64: None,
            deck: "savi",
        };
        let mut prepared = prepare_card(&args, &body.line_text, &prev, &next);
        let prompt_status = if let Some(instructions) = &body.instructions {
            prepared.ai_prompt =
                review_prompt::compose(&prepared.ai_prompt, instructions);
            if body.enrich {
                let cloud = enrichment::Cloud {
                    base_url: &state.config.cloud_url,
                    jwt: &jwt,
                };
                let fresh = enrichment::regenerate(&cloud, &prepared.ai_prompt)
                    .ok_or(
                        "AI could not generate valid details. Your previous \
                         explanation is unchanged.",
                    )?;
                prepared.ai_enrichment = Some(fresh);
                "sent"
            } else {
                "prepared"
            }
        } else {
            "prepared"
        };
        let reading = prepared
            .entries
            .first()
            .and_then(|e| e.readings.first())
            .map(String::as_str);
        let card = crate::card::build_card(&crate::card::CardInput {
            term: &body.term,
            surface: Some(&body.term),
            reading,
            sentence: &body.line_text,
            entries: &prepared.entries,
            kanji: &prepared.kanji,
            furigana: &prepared.furigana,
            enrichment: prepared.ai_enrichment.as_ref(),
            image_filename: None,
            audio_filename: None,
        });
        let result = serde_json::json!({"html":card.back,
             "source":"savi",
             "enriched":prepared.ai_enrichment.is_some(),
             "media":{},
            "prompt":prepared.ai_prompt,
                 "promptStatus":prompt_status,
             "instructions":body.instructions.as_deref().unwrap_or("")});
        if body.instructions.is_some() && body.enrich {
            let path =
                saved_path.ok_or("Could not identify the signed-in owner")?;
            review_prompt::save(&path, &result).map_err(|_| {
                "Could not save \
                 regenerated details"
            })?;
        }
        Ok(result)
    })
    .await
    .map_err(|e| ApiError::internal(format!("Review card: {e}")))?
    .map_err(ApiError::internal)?;
    Ok(Json(result))
}

struct MineArgs<'a> {
    anki_url: &'a str,
    library_dir: &'a std::path::Path,
    /// The cloud AI proxy handle (base URL + relayed JWT) for card enrichment.
    cloud: &'a enrichment::Cloud<'a>,
    audio_path: &'a std::path::Path,
    episode_id: &'a str,
    sidecar: Option<&'a Sidecar>,
    analyzer: Option<&'a dyn Analyzer>,
    line_text: &'a str,
    surface: Option<&'a str>,
    term: &'a str,
    reading: Option<&'a str>,
    image_base64: Option<&'a str>,
    deck: &'a str,
}

struct MineOutcome {
    note_id: i64,
    had_audio: bool,
    had_image: bool,
    /// Whether AI enrichment was attached. `false` = the card fell back to the
    /// dictionary-only body (no provider, or every provider failed) — surfaced
    /// to the extension so the toast can say so instead of silently degrading.
    enriched: bool,
}

struct PreparedCard {
    entries: Vec<crate::card::CardEntry>,
    kanji: Vec<crate::card::CardKanji>,
    furigana: Vec<crate::card::CardFuriganaToken>,
    ai_enrichment: Option<crate::card::CardEnrichment>,
    ai_prompt: String,
}

// Shared by Anki mining and Savi review; preparing content never writes an Anki
// note.
fn prepare_card(
    args: &MineArgs,
    sentence: &str,
    prev_lines: &[String],
    next_lines: &[String],
) -> PreparedCard {
    // 2. Dictionary glosses for the headword (offline JMdict).
    let entries: Vec<crate::card::CardEntry> = crate::dict::lookup(args.term)
        .into_iter()
        .map(|e| crate::card::CardEntry {
            kanji: e.kanji,
            readings: e.readings,
            senses: e
                .senses
                .into_iter()
                .map(|s| crate::card::CardSense {
                    pos: s.pos,
                    glosses: s.glosses,
                })
                .collect(),
        })
        .collect();

    // 3. Kanji breakdown (offline KANJIDIC readings/meanings + RTK keyword /
    //    components / mnemonic, plus example words from JMdict).
    let kanji: Vec<crate::card::CardKanji> = crate::kanji::breakdown(args.term)
        .into_iter()
        .map(|k| {
            let ch = k.kanji.chars().next().unwrap_or(' ');
            let examples = crate::dict::words_with_kanji(ch, 6)
                .into_iter()
                // don't list the mined word itself
                .filter(|e| e.word != args.term)
                .take(3)
                .map(|e| crate::card::CardKanjiExample {
                    word: e.word,
                    reading: e.reading,
                })
                .collect();
            crate::card::CardKanji {
                ch,
                keyword: k.keyword,
                on: k.on,
                kun: k.kun,
                meanings: k.meanings,
                components: k.components,
                story: k.story,
                community_story: k.community_story,
                examples,
            }
        })
        .collect();

    // 3b. Concise kanji context for the AI prompt (offline RTK).
    let kanji_context: String = kanji
        .iter()
        .map(|k| {
            if k.components.is_empty() {
                format!("{}: {}", k.ch, k.keyword)
            } else {
                format!(
                    "{}: {} (components: {})",
                    k.ch,
                    k.keyword,
                    k.components.join(", ")
                )
            }
        })
        .collect::<Vec<_>>()
        .join("\n");

    // 3c. Optional AI enrichment (Lesson 2) — tries the configured provider
    //     chain (OpenRouter → Gemini → Groq → Cerebras → Anthropic). A pure
    //     enhancement, cached on disk by (term, sentence); no provider or an
    //     all-fail just leaves the card dictionary-only.
    let ai_prompt;
    let ai_enrichment = {
        let glosses: Vec<String> = entries
            .iter()
            .flat_map(|e| e.senses.iter())
            .flat_map(|s| s.glosses.iter().cloned())
            .take(8)
            .collect();
        let cache_dir = args.library_dir.join(".enrichment");
        // Whole-episode gist for the scene-level lens — read the FULL
        // transcript the capture stored (every line, not just the watched
        // ones), summarized once and cached per episode. None for a
        // never-captured episode.
        let episode_gist = library_sources::roots(args.library_dir)
            .iter()
            .find_map(|root| episode_transcript(root, args.episode_id))
            .and_then(|lines| {
                enrichment::episode_gist(args.cloud, &cache_dir, &lines)
            });
        ai_prompt = enrichment::build_prompt(
            args.term,
            args.reading,
            sentence,
            &glosses,
            &kanji_context,
            prev_lines,
            next_lines,
            episode_gist.as_deref(),
        );
        enrichment::enrich(
            args.cloud,
            &cache_dir,
            args.term,
            args.reading,
            sentence,
            &glosses,
            &kanji_context,
            &prev_lines,
            &next_lines,
            episode_gist.as_deref(),
        )
    };

    // 3d. Furigana reading line for the sentence (best-effort; needs analyzer).
    let furigana: Vec<crate::card::CardFuriganaToken> = match args.analyzer {
        Some(an) => annotate_line(an, sentence)
            .into_iter()
            .map(|t| {
                let is_target = args.surface == Some(t.text.as_str());
                crate::card::CardFuriganaToken {
                    text: t.text,
                    reading: t.reading,
                    is_target,
                }
            })
            .collect(),
        None => Vec::new(),
    };

    PreparedCard {
        entries,
        kanji,
        furigana,
        ai_enrichment,
        ai_prompt,
    }
}

/// Synchronous mine pipeline (run under `spawn_blocking`): resolve the
/// captured line + its audio window, look up the dictionary, clip the line's
/// audio (best-effort), build the card, and create the Anki note. Audio is a
/// bonus: a missing capture or an ffmpeg failure yields a text-only card, not
/// a failed mine.
fn mine_line_blocking(args: MineArgs) -> Result<MineOutcome, String> {
    // 1. Resolve the canonical sentence + audio window. Prefer the captured
    //    line (its text is exactly what was timed); fall back to on-screen
    //    text. Keep the matched line's POSITION in the sidecar so we can pull
    //    the surrounding lines (the scene) for the AI's in-context sections.
    let matched_pos = args.sidecar.and_then(|s| {
        let want = normalize_ws(args.line_text);
        s.lines.iter().position(|l| normalize_ws(&l.text) == want)
    });
    let matched = match (args.sidecar, matched_pos) {
        (Some(s), Some(i)) => Some(&s.lines[i]),
        _ => None,
    };
    let sentence = matched.map(|l| l.text.as_str()).unwrap_or(args.line_text);

    // 1b. Surrounding dialogue window (the scene): a few lines before/after the
    //     target in spoken order, feeding the word-in-context and scene-subtext
    //     sections. Empty when the line isn't in a captured sidecar (text-only
    //     mine) — enrichment then works from the single line alone.
    const SCENE_WINDOW: usize = 6;
    let (prev_lines, next_lines): (Vec<String>, Vec<String>) =
        match (args.sidecar, matched_pos) {
            (Some(s), Some(i)) => {
                let lo = i.saturating_sub(SCENE_WINDOW);
                let hi = (i + 1 + SCENE_WINDOW).min(s.lines.len());
                (
                    s.lines[lo..i].iter().map(|l| l.text.clone()).collect(),
                    s.lines[i + 1..hi].iter().map(|l| l.text.clone()).collect(),
                )
            }
            _ => (Vec::new(), Vec::new()),
        };

    let PreparedCard {
        entries,
        kanji,
        furigana,
        ai_enrichment,
        ..
    } = prepare_card(&args, sentence, &prev_lines, &next_lines);

    // A filesystem-safe stem shared by the line's audio + screenshot media.
    let stem = match matched {
        Some(l) => {
            format!("savi_{}_{}", sanitize_filename(args.episode_id), l.index)
        }
        None => format!(
            "savi_{}_{}",
            sanitize_filename(args.episode_id),
            short_hash(sentence)
        ),
    };

    // 4. Clip the line's audio out of the condensed episode (best-effort).
    let mut stored_audio: Option<String> = None;
    if let Some(line) = matched.filter(|l| l.end_ms > l.start_ms) {
        if args.audio_path.exists() {
            let mine_dir = args.library_dir.join(".savi-mine");
            if std::fs::create_dir_all(&mine_dir).is_ok() {
                let filename = format!("{stem}.m4a");
                let out = mine_dir.join(&filename);
                let plan = [recap::ReelSegment::Clip {
                    start_ms: line.start_ms,
                    end_ms: line.end_ms,
                }];
                match recap::build_reel(args.audio_path, &plan, &out) {
                    Ok(()) => {
                        if let Some(path) = out.to_str() {
                            anki_client::store_media_file(
                                args.anki_url,
                                &filename,
                                path,
                            )?;
                            stored_audio = Some(filename);
                        }
                        let _ = std::fs::remove_file(&out);
                    }
                    Err(e) => eprintln!(
                        "savi mine: clip failed for '{}': {e}",
                        args.episode_id
                    ),
                }
            }
        }
    }

    // 4a. Mined mid-recording? The finished deliverable doesn't have this line
    //     yet — clip its audio straight from the LIVE capture buffer (the
    //     in-progress .webm segments) so cards made *while watching* get audio.
    //     A no-op (logged) when there's no active capture for this episode.
    if stored_audio.is_none() {
        let mine_dir = args.library_dir.join(".savi-mine");
        if std::fs::create_dir_all(&mine_dir).is_ok() {
            let filename = format!("{stem}.m4a");
            let out = mine_dir.join(&filename);
            let capture_id = capture::safe(args.episode_id);
            match capture::clip_line_from_live_capture(
                args.library_dir,
                &capture_id,
                args.line_text,
                &out,
            ) {
                Ok(()) => {
                    if let Some(path) = out.to_str() {
                        if anki_client::store_media_file(
                            args.anki_url,
                            &filename,
                            path,
                        )
                        .is_ok()
                        {
                            stored_audio = Some(filename);
                        }
                    }
                    let _ = std::fs::remove_file(&out);
                }
                Err(e) => {
                    eprintln!(
                        "savi mine: live-buffer clip skipped for '{}': {e}",
                        args.episode_id
                    )
                }
            }
        }
    }

    // 4b. Store the screenshot (base64 straight to AnkiConnect — no decode).
    let mut stored_image: Option<String> = None;
    if let Some(b64) = args.image_base64.filter(|s| !s.is_empty()) {
        let filename = format!("{stem}.jpg");
        match anki_client::store_media_file_data(args.anki_url, &filename, b64)
        {
            Ok(_) => stored_image = Some(filename),
            Err(e) => eprintln!(
                "savi mine: image store failed for '{}': {e}",
                args.episode_id
            ),
        }
    }

    // 5. Build the card from whatever we resolved.
    let card = crate::card::build_card(&crate::card::CardInput {
        term: args.term,
        surface: args.surface,
        reading: args.reading,
        sentence,
        entries: &entries,
        kanji: &kanji,
        furigana: &furigana,
        enrichment: ai_enrichment.as_ref(),
        image_filename: stored_image.as_deref(),
        audio_filename: stored_audio.as_deref(),
    });

    // 6. Ensure deck + model, then add the note.
    anki_client::create_deck(args.anki_url, args.deck)?;
    anki_client::ensure_savi_model(args.anki_url)?;
    let note_id = anki_client::add_note(
        args.anki_url,
        args.deck,
        &card.front,
        &card.back,
        &card.tags,
        false,
    )?;

    Ok(MineOutcome {
        note_id,
        had_audio: stored_audio.is_some(),
        had_image: stored_image.is_some(),
        enriched: ai_enrichment.is_some(),
    })
}

/// Strip all whitespace for matching an on-screen subtitle line to a captured
/// one (Japanese text has no inter-word spaces; the DOM may add newlines or
/// trailing whitespace the captured SRT doesn't).
fn normalize_ws(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Filesystem-safe stem for a media filename — ASCII alphanumerics kept,
/// everything else (episode ids carry `:`) replaced with `_`.
fn sanitize_filename(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

/// Read the episode's FULL transcript — every subtitle line, not just the
/// watched/captured ones. The capture stored the whole track at
/// `.episodes/<captureId>/subtitles.<fmt>` when recording started (the player
/// loads the entire subtitle file up front, before the episode is watched), so
/// it's available even mid-episode. Returns the cue texts in order, or `None`
/// when no capture exists for this episode.
fn episode_transcript(
    library_dir: &std::path::Path,
    episode_id: &str,
) -> Option<Vec<String>> {
    let dir = library_dir
        .join(".episodes")
        .join(capture::safe(episode_id));
    let content = ["srt", "vtt", "ass"].iter().find_map(|ext| {
        std::fs::read_to_string(dir.join(format!("subtitles.{ext}"))).ok()
    })?;
    let lines: Vec<String> = crate::condense::parse_subtitles(&content)
        .ok()?
        .into_iter()
        .map(|l| l.text)
        .filter(|t| !t.trim().is_empty())
        .collect();
    (!lines.is_empty()).then_some(lines)
}

/// Translate the extension's platform episode id (`netflix:<videoId>`) into the
/// deliverable's library path (`<show>/<ep>`) by reading the capture's
/// `episode.json`. Falls back to the raw id (flat / legacy / not-yet-captured).
fn resolve_library_id(
    library_dir: &std::path::Path,
    episode_id: &str,
) -> String {
    let capture_id = capture::safe(episode_id);
    let meta = library_dir
        .join(".episodes")
        .join(&capture_id)
        .join("episode.json");
    if let Ok(raw) = std::fs::read_to_string(&meta) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(lib) = v
                .get("libraryId")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
            {
                return lib.to_string();
            }
        }
    }
    episode_id.to_string()
}

/// A short hex hash for a media-filename discriminator when a line isn't in the
/// sidecar (no line index to key on).
fn short_hash(s: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    format!("{:x}", h.finish())
}

#[cfg(test)]
mod test_http;

#[cfg(test)]
mod tests;
