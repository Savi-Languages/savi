use super::*;
mod shelf {
    include!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/watch_shelf_pg.rs"
    ));
}
// Imported HERE rather than at file scope: the only call site is inside
// this feature-gated module, so a top-level import reads as dead in a
// default build and invites exactly the removal that broke the postgres
// build once already.
use crate::savi_warn;
use savi_core::encounter::ActionKind;
use savi_core::engagement::ActivityKind;
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions, PgRow};
use sqlx::Row;
use std::str::FromStr;

/// Supabase Postgres backend. A single `events_seq` sequence stamps both
/// tables so the pull stream is globally ordered. Idempotency is the
/// `id` primary key + `ON CONFLICT DO NOTHING`.
pub struct PgStore {
    pool: PgPool,
}

pub(super) mod postgres_accounts;
pub(super) mod postgres_chat;
pub(super) mod postgres_engagement;
pub(super) mod postgres_history;
pub(super) mod postgres_ingest;
pub(super) mod postgres_media;
pub(super) mod postgres_preferences;
pub(super) mod postgres_reading;
pub(super) mod postgres_review_content;
pub(super) mod postgres_review_history;
pub(super) mod postgres_review_jobs;
pub(super) mod postgres_review_knowledge;
pub(super) mod postgres_snapshot_read;
pub(super) mod postgres_snapshot_write;
pub(super) mod postgres_stream_queries;
pub(super) mod postgres_watch_actions;
pub(super) mod postgres_watch_queries;

mod rows;
use rows::{
    data_row_bytes, drive_token_row, playback_position_row, row_to_action,
    row_to_api_key, row_to_chat_session, row_to_encounter, row_to_leaf,
    row_to_review, row_to_session, row_to_simulation, SIM_COLUMNS,
};
mod review_helpers;
use review_helpers::{
    cue_job, reconcile_ready, retired_ids, review_job_row, source_retired,
    word_knowledge,
};
mod connection;
mod diagnostics;
mod rollups;
#[cfg(test)]
mod tests;
