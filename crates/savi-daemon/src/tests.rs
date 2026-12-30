//! Route tests over `tower::oneshot` — no sockets, no TLS (TLS binding is
//! the shell's concern). A fake whitespace analyzer registered as "xx"
//! keeps the default loop independent of the embedded JA dictionary; the
//! production JaAnalyzer path is covered by savi-core's ja-gated tests.

use super::*;
use crate::store::EventStore;
use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use savi_core::analyzer::AnalyzerRegistry;
use savi_core::analyzer::{AnalyzedToken, Analyzer};
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::vocab::{Bucket, EventLog};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

mod ambient_preferences;
mod authentication;
mod capture_analytics;
mod capture_diagnostics;
mod capture_finalization;
mod capture_fixtures;
mod capture_lifecycle;
mod capture_recovery;
mod capture_sessions;
mod capture_tap;
mod engagement;
mod explain;
mod fixtures;
mod http;
mod ingestion;
mod library;
mod library_delete;
mod outbox;
mod playback_generations;
mod playback_recovery;
mod playback_state;
mod reading_tools;
mod recap_routes;
mod study_tools;
mod sync_acknowledgement;
mod sync_fixtures;
mod sync_manifest;
mod sync_provenance;
mod sync_restore;
mod takes;
mod targets;
mod watch_evidence;
mod youtube_ingestion;
