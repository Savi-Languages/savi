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

#[path = "http/account_auth.rs"]
mod account_auth;
#[path = "http/ambient_config.rs"]
mod ambient_config;
#[path = "http/anki_import.rs"]
mod anki_import;
#[path = "http/anki_prepare.rs"]
mod anki_prepare;
#[path = "http/anki_routes.rs"]
mod anki_routes;
#[path = "http/annotations.rs"]
mod annotations;
#[path = "http/capture_finish.rs"]
mod capture_finish;
#[path = "http/capture_playback.rs"]
mod capture_playback;
#[path = "http/capture_start.rs"]
mod capture_start;
#[path = "http/capture_transcript.rs"]
mod capture_transcript;
#[path = "http/daemon_state.rs"]
mod daemon_state;
#[path = "http/dictionary.rs"]
mod dictionary;
#[path = "http/errors.rs"]
mod errors;
#[path = "http/ingest.rs"]
mod ingest;
#[path = "http/learning_events.rs"]
mod learning_events;
#[path = "http/library.rs"]
mod library;
#[path = "http/library_assets.rs"]
mod library_assets;
#[path = "http/library_identity.rs"]
mod library_identity;
#[path = "http/outbox_routes.rs"]
mod outbox_routes;
#[path = "http/recap_routes.rs"]
mod recap_routes;
#[path = "http/router.rs"]
mod router;
#[path = "http/sync_delete.rs"]
mod sync_delete;
#[path = "http/sync_manifest.rs"]
mod sync_manifest;
#[path = "http/sync_restore.rs"]
mod sync_restore;
#[path = "http/takes.rs"]
mod takes;

use account_auth::{auth, post_auth_trust};
pub use account_auth::{AccountStatus, OwnerJwt};
use ambient_config::{post_config_ambient_langs, post_self_audio};
use anki_import::{get_anki_decks, get_anki_knowledge, post_anki_import};
use anki_prepare::{mine_line_blocking, normalize_ws, prepare_card, MineArgs};
use anki_routes::{post_anki_mine, post_review_card};
use annotations::{get_annotated, get_synthesis};
use capture_finish::{
    claim_capture, finish_claimed_capture, post_capture_finish,
    run_capture_task, sweep_orphan_captures, CaptureFinishBody, ORPHAN_IDLE,
    ORPHAN_SWEEP_EVERY,
};
use capture_playback::{
    apply_playback_state, capture_writer, dispatch_playback,
    post_audio_fragment, post_capture_chunk, post_capture_playback_state,
    PlaybackStateBody,
};
use capture_start::{
    get_capture_state, post_capture_start, segment_close_reporter,
    start_capture,
};
use capture_transcript::{
    post_capture_subtitles, post_episode_transcript, write_capture_transcript,
};
use daemon_state::start_ambient_if_configured;
use dictionary::{
    get_dict, get_kanji, post_explain, post_segment, post_tokenize,
};
use ingest::{post_ingest, post_ingest_youtube};
use learning_events::{
    post_events_session, post_flag, post_heard, post_mark_known, post_watched,
};
use library::list_episodes;
pub use library::EpisodeSummary;
use library_assets::{
    get_audio, get_episode, get_sidecar_raw, get_subtitles, m4a_mime,
    post_episode_lang,
};
use library_identity::{episode_transcript, resolve_library_id, short_hash};
use outbox_routes::{get_outbox, post_outbox_ack};
use recap_routes::{get_recap_audio, post_recap, select_recap_words};
pub use router::{build_app, build_router, serve};
use sync_delete::{
    delete_checked, delete_episode, delete_synced_episode,
    require_recording_writer, with_recording_writer,
};
use sync_manifest::{build_sync_manifest, get_sync_manifest};
use sync_restore::{post_restore, post_take_import, read_restore_revision};
use takes::{delete_take, get_take_audio, get_takes, post_select_takes};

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

mod recent_episodes;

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

pub use savi_core::language_packs;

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

#[cfg(test)]
#[path = "http/error_tests.rs"]
mod error_tests;

// ── Router ───────────────────────────────────────────────────────────────

/// The desktop webview's own origins: `tauri://localhost` (macOS, Linux),
/// `http(s)://tauri.localhost` (WebView2 on Windows), and the dev server
/// (`devUrl` in tauri.conf.json).
pub const WEBVIEW_ORIGINS: [&str; 4] = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
];

/// Random shared token for first-run config.
pub fn generate_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// How often to re-check for a model that isn't there yet. The shell may be
/// downloading it right now; a stat call every 15s costs nothing and the task
/// ends the moment it lands.
const MODEL_POLL_EVERY: std::time::Duration =
    std::time::Duration::from_secs(15);

const DEFAULT_RECAP_LIMIT: usize = 8;

#[cfg(test)]
mod test_http;

#[cfg(test)]
mod tests;
