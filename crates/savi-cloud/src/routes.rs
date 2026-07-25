//! HTTP handlers. Sync endpoints store/serve raw events; read endpoints fetch
//! a user's streams and project them through savi-core's Level-2 functions.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::Json;
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::review;
use savi_core::sync::{EventBatch, PushResponse};
use savi_core::vocab::{buckets_over, report_over, Bucket, BucketReport};
use serde::{Deserialize, Serialize};

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::store::SettingRow;
use crate::AppState;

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
        "version": env!("CARGO_PKG_VERSION"),
        "gitSha": env!("SAVI_GIT_SHA"),
        "builtAt": env!("SAVI_BUILT_AT"),
    }))
}

/// `POST /v2/events` — idempotent batch ingest for the authenticated user.
pub async fn post_events(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(batch): Json<EventBatch>,
) -> ApiResult<Json<PushResponse>> {
    Ok(Json(state.store.ingest(&user, batch).await?))
}

/// `GET /v2/words/{lang}/report` — the New/WordBox projection, computed in the
/// cloud with the exact code the daemon runs locally. Path mirrors the daemon
/// so the shared UI's ApiClient hits either backend unchanged. Languages
/// without an analyzer contribute actions only (no exposures).
pub async fn get_words_report(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
) -> ApiResult<Json<BucketReport>> {
    let (encs, acts, _revs) = state.store.streams(&user, &lang).await?;
    let report = match state.analyzers.get(&lang) {
        Some(analyzer) => report_over(&lang, &encs, &acts, |e| {
            analyzer.reportable_lemmas(&e.surface).into_iter().next().map(|t| t.lemma)
        }),
        None => report_over(&lang, &encs, &acts, |_| None),
    };
    Ok(Json(report))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketsResponse {
    /// lemma → bucket (`new` | `word_box` | `known`). Untracked lemmas are absent.
    buckets: HashMap<String, Bucket>,
}

/// `GET /v2/words/{lang}/buckets` — the Known-INCLUSIVE per-lemma bucket map,
/// the same `buckets_over` projection the daemon runs locally. Unlike
/// [`get_words_report`] (New/WordBox only), this exposes `known` too, so a
/// client can decide "gloss this word iff it is not yet Known" (SV-13).
/// Untracked lemmas are simply absent (→ treat as not-known → gloss).
pub async fn get_words_buckets(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
) -> ApiResult<Json<BucketsResponse>> {
    let (encs, acts, _revs) = state.store.streams(&user, &lang).await?;
    let buckets = match state.analyzers.get(&lang) {
        Some(analyzer) => buckets_over(&lang, &encs, &acts, |e| {
            analyzer.reportable_lemmas(&e.surface).into_iter().next().map(|t| t.lemma)
        }),
        None => buckets_over(&lang, &encs, &acts, |_| None),
    };
    Ok(Json(BucketsResponse { buckets }))
}

#[derive(Deserialize)]
pub struct MarkKnownBody {
    lang: String,
    lemma: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeardTextBody {
    lang: String,
    /// The subtitle line text — the cloud tokenizes it (the client on web /
    /// phone has no analyzer). For a LOCAL episode the daemon does this from
    /// its sidecar; this is the same thing for a Drive-sourced episode.
    text: String,
    source: Option<String>,
    occurred_at_ms: Option<i64>,
}

/// Base language subtag ("ja-CC" → "ja"), matching the daemon's normalize.
fn base_lang(lang: &str) -> String {
    lang.split(['-', '_']).next().unwrap_or(lang).trim().to_lowercase()
}

/// `POST /v2/events/heard` — playback exposure for a Drive-sourced episode
/// (web / phone, no daemon). Tokenizes the line with the SAME savi-core
/// analyzer the daemon runs and ingests one Level-1 `TokenEncounter` per
/// reportable token, so passive listening still feeds the word report. A
/// language without an analyzer records nothing (returns 0). Server-generated
/// UUIDs — the exposure stream is high-volume and approximate, matching the
/// daemon's `post_heard`.
pub async fn post_heard(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<HeardTextBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let lang = base_lang(&body.lang);
    let mut encounters = Vec::new();
    if let Some(analyzer) = state.analyzers.get(&lang) {
        for token in analyzer.reportable_lemmas(&body.text) {
            let mut e = TokenEncounter::new(&lang, &token.surface, body.source.clone());
            e.reading = token.reading;
            e.pos = Some(token.pos);
            if let Some(ms) = body.occurred_at_ms {
                e.occurred_at_ms = ms;
            }
            encounters.push(e);
        }
    }
    let lemmas = encounters.len();
    state
        .store
        .ingest(&user, EventBatch { encounters, ..Default::default() })
        .await?;
    Ok(Json(serde_json::json!({ "lemmas": lemmas })))
}

/// `GET /v2/settings` — every mutable setting for the authenticated user.
/// Settings are the deliberate LWW exception to the append-only event model
/// (CLAUDE.md: "mutable bits are last-write-wins").
pub async fn get_settings(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    let settings = state.store.settings(&user).await?;
    Ok(Json(serde_json::json!({ "settings": settings })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutSettingBody {
    value: serde_json::Value,
    /// Client clock, the LWW tiebreaker. Ties accept (`>=`) — see the store.
    updated_at_ms: i64,
}

/// Keys are app-defined names ("audioSync"), not user text — reject anything
/// that couldn't be one so junk rows can't accumulate under a stolen JWT.
fn valid_setting_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// `PUT /v2/settings/{key}` — last-write-wins upsert. Always answers with the
/// winning row, so a client that lost the race converges without a re-fetch.
pub async fn put_setting(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
    Json(body): Json<PutSettingBody>,
) -> ApiResult<Json<SettingRow>> {
    if !valid_setting_key(&key) {
        return Err(ApiError::bad_request("invalid setting key"));
    }
    // Cap the value size: settings are small config objects, not blob storage.
    const MAX_VALUE_BYTES: usize = 16 * 1024;
    if serde_json::to_vec(&body.value).map(|v| v.len()).unwrap_or(usize::MAX) > MAX_VALUE_BYTES {
        return Err(ApiError::bad_request("setting value too large (16 KiB max)"));
    }
    let row = state.store.put_setting(&user, &key, body.value, body.updated_at_ms).await?;
    Ok(Json(row))
}

/// `POST /v2/words/mark-known` — record a one-tap "I know this" as a
/// `marked_known` action for the authenticated user, then ingest it. The web
/// client writes straight to the cloud (the daemon writes locally and syncs);
/// the path mirrors the daemon so the shared UI is unchanged.
pub async fn post_mark_known(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<MarkKnownBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let action = LearningAction::marked_known(&body.lang, &body.lemma);
    state
        .store
        .ingest(&user, EventBatch { actions: vec![action], ..Default::default() })
        .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ── SV-20: the Anki-style word reviewer ─────────────────────────────────────

/// The replay + filter shared by the three review endpoints: fold this user's
/// streams into the modified-FSRS deck (docs/review-algorithm.md) and build
/// the lemma-exclusion predicate (ES proper-noun heuristic; grammar words are
/// already dropped by the analyzer's reportable-lemma filter).
async fn review_deck(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<review::Deck, ApiError> {
    let (encs, _acts, revs) = state.store.streams(user, lang).await?;
    let deck = match state.analyzers.get(lang) {
        Some(analyzer) => review::Deck::fold(
            lang,
            &encs,
            &revs,
            review::DepthWeights::default(),
            |e: &TokenEncounter| {
                analyzer.reportable_lemmas(&e.surface).into_iter().next().map(|t| t.lemma)
            },
        ),
        None => review::Deck::fold(lang, &encs, &revs, review::DepthWeights::default(), |_| None),
    };
    Ok(deck)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSessionQuery {
    /// Session card count (the slider). Clamped to [1, 100]; default 20.
    #[serde(default)]
    size: Option<usize>,
    /// "comprehension" (default) or "production".
    #[serde(default)]
    mode: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSessionResponse {
    cards: Vec<SessionCardDto>,
    backlog_size: usize,
    throughput_per_day: f64,
    generated_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCardDto {
    lemma: String,
    direction: review::Direction,
    urgency: f64,
    senses: Vec<SessionSenseDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSenseDto {
    sense_key: String,
    gloss: String,
    /// True when the label was AI-generated at session time because no stored
    /// label existed (bare-only history). Rating the card persists it.
    generated: bool,
    urgency: f64,
    retrievability: f64,
}

/// Trailing window for the review-throughput estimate (days).
const THROUGHPUT_WINDOW_DAYS: i64 = 14;
/// Cold-start reviews/day before any history exists.
const DEFAULT_THROUGHPUT: f64 = 20.0;

/// `GET /v2/review/{lang}/session?size=N&mode=comprehension|production` —
/// assemble an urgency-ranked review session (SV-20). Senses with no stored
/// label get a context-free AI-generated gloss (`generated: true`); once the
/// user rates the card, the review event persists that label (self-healing).
pub async fn get_review_session(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
    axum::extract::Query(q): axum::extract::Query<ReviewSessionQuery>,
) -> ApiResult<Json<ReviewSessionResponse>> {
    let size = q.size.unwrap_or(20).clamp(1, 100);
    let mode = match q.mode.as_deref() {
        None | Some("comprehension") => review::Direction::Comprehension,
        Some("production") => review::Direction::Production,
        Some(other) => return Err(ApiError::bad_request(format!("unknown mode: {other}"))),
    };
    let deck = review_deck(&state, &user, &lang).await?;
    let now = savi_core::event::now_ms();
    let throughput = deck.throughput_per_day(now, THROUGHPUT_WINDOW_DAYS, DEFAULT_THROUGHPUT);
    // Session identity doubles as the vicinity-shuffle seed: same day + same
    // backlog → same session (deterministic), new day → fresh rotation.
    let seed = (now.div_euclid(86_400_000) as u64) ^ fxhash(&user);
    let cards = {
        let deck_ref = &deck;
        review::assemble_session(deck_ref, mode, size, now, throughput, seed, |lemma| {
            review::is_probable_proper_noun(deck_ref, lemma)
        })
    };
    let (backlog_size, _) = review::urgency_histogram(&deck, mode, now, throughput, 1, |lemma| {
        review::is_probable_proper_noun(&deck, lemma)
    });

    // Fallback gloss generation for senseless (bare-only) words.
    let mut dtos = Vec::with_capacity(cards.len());
    for card in cards {
        let mut senses = Vec::with_capacity(card.senses.len());
        for s in card.senses {
            let (gloss, generated) = if s.gloss.trim().is_empty() {
                match generate_gloss(&state, &lang, &card.lemma).await {
                    Some(g) => (g, true),
                    None => continue, // no provider configured — skip the sense
                }
            } else {
                (s.gloss, false)
            };
            senses.push(SessionSenseDto {
                sense_key: s.sense_key,
                gloss,
                generated,
                urgency: s.urgency,
                retrievability: s.retrievability,
            });
        }
        if senses.is_empty() {
            continue; // a word whose only sense had no label and no generator
        }
        dtos.push(SessionCardDto {
            lemma: card.lemma,
            direction: card.direction,
            urgency: card.urgency,
            senses,
        });
    }

    Ok(Json(ReviewSessionResponse {
        cards: dtos,
        backlog_size,
        throughput_per_day: throughput,
        generated_at: now,
    }))
}

async fn generate_gloss(state: &Arc<AppState>, lang: &str, lemma: &str) -> Option<String> {
    let ai = state.ai.clone()?;
    let lang = lang.to_string();
    let lemma = lemma.to_string();
    tokio::task::spawn_blocking(move || crate::ai::gloss_word(&ai, &lang, &lemma))
        .await
        .ok()
        .flatten()
}

/// Cheap deterministic string hash for the per-user seed component.
fn fxhash(s: &str) -> u64 {
    s.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x1000_0000_01b3))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewOverviewResponse {
    backlog_size: usize,
    histogram: Vec<review::UrgencyBin>,
    throughput_per_day: f64,
    generated_at: i64,
}

/// Histogram bin count for the SV-22 urgency-distribution graph.
const OVERVIEW_BINS: usize = 20;

/// `GET /v2/review/{lang}/overview?mode=…` — backlog size + raw urgency
/// histogram bins. Consumed by SV-22's Review page (which smooths the curve
/// client-side).
pub async fn get_review_overview(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
    axum::extract::Query(q): axum::extract::Query<ReviewSessionQuery>,
) -> ApiResult<Json<ReviewOverviewResponse>> {
    let mode = match q.mode.as_deref() {
        None | Some("comprehension") => review::Direction::Comprehension,
        Some("production") => review::Direction::Production,
        Some(other) => return Err(ApiError::bad_request(format!("unknown mode: {other}"))),
    };
    let deck = review_deck(&state, &user, &lang).await?;
    let now = savi_core::event::now_ms();
    let throughput = deck.throughput_per_day(now, THROUGHPUT_WINDOW_DAYS, DEFAULT_THROUGHPUT);
    let (backlog_size, histogram) =
        review::urgency_histogram(&deck, mode, now, throughput, OVERVIEW_BINS, |lemma| {
            review::is_probable_proper_noun(&deck, lemma)
        });
    Ok(Json(ReviewOverviewResponse {
        backlog_size,
        histogram,
        throughput_per_day: throughput,
        generated_at: now,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProficiencyResponse {
    /// lemma → proficiency in [0, 1] (exposure-weighted mean retrievability
    /// of the comprehension pairs). Untracked lemmas are absent — treat as 0
    /// (gloss). The glossing rule: gloss when below the user's threshold
    /// (roaming setting `review.glossThreshold`, default 0.8).
    proficiency: HashMap<String, f64>,
    generated_at: i64,
}

/// `GET /v2/words/{lang}/proficiency` — the SV-20 by-product that drives (and
/// dominates) the extension's glossing decision, superseding the binary
/// buckets signal.
pub async fn get_words_proficiency(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
) -> ApiResult<Json<ProficiencyResponse>> {
    let deck = review_deck(&state, &user, &lang).await?;
    let now = savi_core::event::now_ms();
    Ok(Json(ProficiencyResponse {
        proficiency: review::proficiency_map(&deck, now),
        generated_at: now,
    }))
}
