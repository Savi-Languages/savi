//! HTTP handlers. Sync endpoints store/serve raw events; read endpoints fetch
//! a user's streams and project them through savi-core's Level-2 functions.

mod distribution;
mod engagement;
mod ingest;
mod posters;
mod preferences;
mod projection_build;
mod projections;
mod review_overview;
mod review_session;
mod words;

#[cfg(test)]
use distribution::distribution_key;
pub(crate) use distribution::distribution_key_prefix;
pub use distribution::{
    get_words_distribution, BandCoverage, DistributionQuery,
    DistributionResponse, DomainCoverage, WindowGain, WordsSummary,
};
pub use engagement::{
    get_session_history, get_stats_engagement, personal_stats, EngagementQuery,
    EngagementReport, ImportedDay,
};
pub(crate) use ingest::{base_lang, ingest};
pub use ingest::{
    post_events, post_heard, post_heard_once, post_mark_known, HeardTextBody,
    MarkKnownBody,
};
pub use posters::{get_posters, PosterQuery, PosterResponse};
pub use preferences::{
    episode_recall, get_playback_position, get_settings, put_playback_position,
    put_setting, put_setting_if_version, ConditionalSettingBody,
    PutPlaybackPositionBody, PutSettingBody, RecallMark,
};
use projection_build::build_projections;
pub use projections::PERSIST_DELTA_ROWS;
pub(crate) use projections::{
    deck_over, projections, review_deck, tokens_per_day, word_values,
};
use projections::{latest_instant, persist};
pub use review_overview::{get_review_overview, ReviewOverviewResponse};
#[cfg(test)]
use review_session::{card_contexts, fxhash, mix64};
pub use review_session::{
    get_review_session, CardContextDto, ReviewSessionQuery,
    ReviewSessionResponse, SessionCardDto, SessionSenseDto,
};
use review_session::{DEFAULT_THROUGHPUT, THROUGHPUT_WINDOW_DAYS};
pub use words::{
    get_words_buckets, get_words_list, get_words_proficiency, get_words_report,
    post_words_warm, BucketsQuery, BucketsResponse, ProficiencyResponse,
    WarmResponse, WordListQuery, WordListResponse, WordListRow,
};

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::posters::PosterRow;
use crate::store::{PlaybackPositionRow, SettingRow};
use crate::AppState;
use crate::{savi_info, savi_notice, savi_warn};
use axum::extract::{Path, Query, State};
use axum::Json;
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::engagement::{
    bucket_over, speech_over, top_sources_over, totals_over, ActivityKind,
    EngagementBucket, EngagementByKind, EngagementSession, SourceTotal,
    SpeechByKind, DEFAULT_BUCKET_MS,
};
use savi_core::event::now_ms;
use savi_core::review;
use savi_core::sync::{EventBatch, PushResponse};
use savi_core::vocab::{Bucket, BucketReport};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

pub async fn health() -> &'static str {
    "ok"
}

/// `GET /v2/info` — build identification: the global semver (workspace
/// version, synced from the root package.json), the git SHA, and the build
/// time. Unauthenticated like health (nothing user-specific; answers "what is
/// deployed?" with one curl). Health stays a bare "ok" — Cloud Run probes it.
pub async fn info() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "service": "savi-cloud",
        "capabilities": {"heardOnceV1": true},
        "version": env!("CARGO_PKG_VERSION"),
        "gitSha": env!("SAVI_GIT_SHA"),
        "builtAt": env!("SAVI_BUILT_AT"),
    }))
}

/// Whether an ambient bundle id belongs to one of the user's deliberate apps
/// (case already folded by the callers).
///
use crate::store::is_deliberate_bundle;

#[cfg(test)]
mod distribution_key_tests;
#[cfg(test)]
mod rotation_tests;
