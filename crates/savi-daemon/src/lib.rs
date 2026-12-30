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
#[path = "http/ambient_startup.rs"]
mod ambient_startup;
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
use ambient_startup::start_ambient_if_configured;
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
use library_identity::{
    episode_transcript, resolve_library_id, short_hash, valid_id,
};
use outbox_routes::{get_outbox, post_outbox_ack};
use recap_routes::{get_recap_audio, post_recap, select_recap_words};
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

mod capture_diagnostics;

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

mod server_config;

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

use crate::synthesis::{synthesize, EpisodeSynthesis, SynthesisEntry};

use savi_core::analyzer::Analyzer;

use savi_core::encounter::{LearningAction, TokenEncounter};

pub use savi_core::language_packs;

use savi_core::vocab::{Bucket, BucketReport};

pub(crate) use capture_diagnostics::capture_error_code;
#[cfg(test)]
pub(crate) use capture_diagnostics::verbose_from_env;
pub use capture_diagnostics::{
    verbose_logging, CaptureEvent, CaptureFault, CaptureWarning, EventSink,
    FaultSink, WarnSink,
};

pub use daemon_state::{
    AppState, TapFactory, BROWSER_BUSY_GRACE_MS, SELF_AUDIO_GRACE_MS,
};
pub use errors::ApiError;
pub use router::{build_app, build_router, serve, WEBVIEW_ORIGINS};
#[cfg(test)]
pub(crate) use server_config::default_ambient_langs;
pub use server_config::{
    default_ambient_langs_public, generate_token, ServerConfig,
};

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

#[cfg(test)]
#[path = "http/error_tests.rs"]
mod error_tests;

#[cfg(test)]
mod test_http;

#[cfg(test)]
mod tests;
