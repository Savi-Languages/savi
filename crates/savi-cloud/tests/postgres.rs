//! Integration test against a REAL Postgres (Supabase). Compiled only with
//! `--features postgres`, and skipped at runtime unless `DATABASE_URL` is set,
//! so it never blocks the default suite.
//!
//! Run it once Supabase is provisioned:
//!   DATABASE_URL=postgres://... \
//!     cargo test -p savi-cloud --features postgres --test postgres --
//!     --nocapture
#![cfg(feature = "postgres")]

use savi_cloud::store::{
    ApiKeyRow, ChatSessionRow, ChatTurnUpdate, ChatWrite, KeyCaps, PgStore,
    Store,
};
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::sync::EventBatch;

#[path = "postgres/api_keys.rs"]
mod api_keys;
#[path = "postgres/chat_sessions.rs"]
mod chat_sessions;
#[path = "postgres/engagement.rs"]
mod engagement;
#[path = "postgres/fixtures.rs"]
mod fixtures;
#[path = "postgres/lemma_snapshots.rs"]
mod lemma_snapshots;
#[path = "postgres/migrations.rs"]
mod migrations;
#[path = "postgres/settings.rs"]
mod settings;
#[path = "postgres/simulations.rs"]
mod simulations;
#[path = "postgres/streams.rs"]
mod streams;
