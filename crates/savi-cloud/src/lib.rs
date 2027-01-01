//! Savi cloud: the all-Rust source-of-truth API.
//!
//! Responsibilities (CLAUDE.md restructure): store the append-only event log
//! (Postgres), serve event sync (`POST /v2/events`), and compute Level-2
//! projections for thin web/mobile clients via savi-core — the SAME code the
//! daemon runs, so reports never diverge. Auth is Supabase-issued JWT
//! verification only (the cloud owns no sessions).

pub mod ai;
pub mod auth;
pub mod chat;
pub mod crypto;
pub mod deck_cache;
pub mod drive;
pub mod error;
pub mod frequency;
pub mod gloss;
pub mod google;
pub mod keys;
pub mod lemma_state;
// Declared BEFORE its callers so the `#[macro_export]` macros resolve during
// the same compilation unit; `#[macro_export]` puts them at the crate root.
pub mod llm_json;
pub mod logging;
pub mod objects;
pub mod opensubs;
pub mod posters;
pub mod read_cache;
pub mod reading;
pub mod reading_evidence_cache;
pub mod reading_knowledge;
mod review_card;
mod review_lookup;
pub mod review_pipeline;
pub mod routes;
pub mod scene_coach;
pub mod shows;
pub mod sim;
pub mod store;
pub mod stt;
pub mod stt_route;
mod study;
mod study_coverage;
pub mod supersense;
mod target_dictionary;
pub mod targets;
/// SV-23: fitting the review depth weights to observed review outcomes.
/// Pure math except for `train::extract`, which is `postgres`-gated.
pub mod train;
pub mod watch_discovery;
pub mod watch_review;
pub mod watch_selection;
mod watch_shelf;
mod word_history;

use std::sync::Arc;

use axum::http::{header, HeaderValue, Method};
use axum::routing::{delete, get, post, put};
use axum::Router;
use savi_core::analyzer::AnalyzerRegistry;
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::auth::Auth;
use crate::store::Store;

pub struct AppState {
    pub store: Arc<dyn Store>,
    /// Level-2 projections folded once and shared across reads (SV-26).
    /// Belongs to the instance, not the process: it is only valid for the
    /// `store` above. Default-constructed — it is a pure cache.
    pub deck_cache: deck_cache::DeckCache,
    pub reading_evidence_cache: reading_evidence_cache::ReadingEvidenceCache,
    pub coverage_cache: study_coverage::CoverageCache,
    /// The built `GET /v2/words/{lang}/distribution` response, memoised
    /// against the fold it was built from (SV-26). Separate from `deck_cache`
    /// because the expensive half of that endpoint is NOT the fold — it is the
    /// gains row, which asks about PAST cutoffs. See `read_cache`.
    pub distribution_cache: read_cache::ReadCache<routes::DistributionResponse>,
    /// Bounded, instance-local single-flight locks for target profile and pick
    /// generation.
    pub target_locks: targets::TargetLocks,
    /// Per-language analyzers (Level-2 lemmatization), built lazily on first
    /// use so a non-Japanese user never loads the Japanese dictionary.
    pub analyzers: AnalyzerRegistry,
    pub auth: Auth,
    /// The Google Drive token broker; `None` when the OAuth env isn't set,
    /// in which case every /v2/drive route answers 501.
    pub drive: Option<Arc<drive::DriveState>>,
    /// The AI proxy (LLM chat + translation); `None` when no provider key is
    /// configured, in which case every /v2/ai route answers 501. This is the
    /// sole place API keys live (SV-16).
    pub ai: Option<Arc<ai::AiState>>,
    /// Show-artwork lookup; `None` when TMDB_READ_TOKEN isn't set, in which
    /// case /v2/posters answers 501 and clients use generated tiles.
    pub posters: Option<Arc<posters::PosterState>>,
    /// Media metadata (TMDB search/detail/season for TV, search/detail for
    /// movies) for the show/movie selectors (SV-30, widened SV-48); `None`
    /// when TMDB_READ_TOKEN isn't set → those routes 501.
    pub media: Option<Arc<shows::MediaMetaState>>,
    /// OpenSubtitles transport for the show selector. Always present — the
    /// credential is per-user (`api_keys` table), so "unconfigured" is a
    /// per-user 412, never a deployment 501.
    pub subs: Arc<dyn opensubs::SubtitleProvider>,
    /// Object storage for scene transcripts (SV-10); `None` when unconfigured,
    /// in which case `/v2/chat/sessions` answers 501 and scenes are playable
    /// but not saved.
    pub objects: Option<Arc<dyn objects::ObjectStore>>,
    /// Speech-to-text for scene practice (SV-10); `None` when no provider key
    /// is configured, in which case `/v2/ai/transcribe` answers 501 and the
    /// UI falls back to typing.
    pub stt: Option<Arc<stt::SttState>>,
    /// At-rest sealing secret for the user's OWN LLM provider keys (SV-10),
    /// from `SAVI_KEY_SEAL_SECRET`. `None` → storing one answers 501, and the
    /// user simply falls back to savi's env-configured chain. Separate from
    /// the Drive key so rotating one class doesn't invalidate the other.
    pub seal_key: Option<Arc<crypto::TokenKey>>,
}

impl AppState {
    /// Distribution responses BUILT for this user+language since the process
    /// started, across every set of gain cutoffs.
    ///
    /// Exists for tests: whether two requests shared one build is invisible in
    /// their bodies — a correct uncached implementation returns identical
    /// bodies — so the guarantee has to be observed at the cache.
    pub fn distribution_builds(&self, user: &str, lang: &str) -> u64 {
        self.distribution_cache
            .builds_with_prefix(&routes::distribution_key_prefix(user, lang))
    }
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        // Liveness — the one UNauthenticated /v2 route. Under /v2 so it's
        // reached through the same-origin Firebase `/v2/**` proxy (and matches
        // the daemon's `/v2/health`).
        .route("/v2/health", get(routes::health))
        .route(
            "/v2/study/coverage",
            post(study_coverage::coverage)
                .layer(axum::extract::DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/v2/reading",
            get(reading::list)
                .post(reading::create)
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/v2/reading/{id}", get(reading::get).put(reading::update))
        .route("/v2/reading/{id}/evidence", get(reading::evidence))
        .route(
            "/v2/review-worker/health",
            get(review_pipeline::worker_health),
        )
        .route(
            "/v2/watch-review",
            get(watch_review::list).post(watch_review::save),
        )
        .route(
            "/v2/watch-review/vocabulary",
            get(review_pipeline::vocabulary),
        )
        .route(
            "/v2/watch-review/reconcile",
            post(review_pipeline::reconcile_legacy),
        )
        .route(
            "/v2/watch-review/retry",
            post(review_pipeline::retry_failed),
        )
        .route("/v2/watch-review/prepare", post(review_pipeline::prepare))
        .route(
            "/v2/watch-review/content",
            get(review_pipeline::content::get)
                .put(review_pipeline::content::commit)
                .layer(axum::extract::DefaultBodyLimit::max(1024 * 1024)),
        )
        .route(
            "/v2/watch-review/analysis/{id}",
            get(review_pipeline::status).post(review_pipeline::retry),
        )
        .route(
            "/v2/watch-review/baseline",
            put(review_pipeline::bootstrap)
                .layer(axum::extract::DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route(
            "/v2/watch-review/discover",
            get(watch_discovery::status).post(watch_discovery::discover),
        )
        .route("/v2/review/card", post(review_card::review_card))
        .route(
            "/v2/study/episode",
            // Escaped JSON may need six bytes per decoded ASCII byte.
            post(study::episode)
                .layer(axum::extract::DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route("/v2/tokenize", post(review_lookup::tokenize))
        .route("/v2/dict/{lang}/{term}", get(review_lookup::dictionary))
        .route(
            "/v2/watch-review/episodes",
            get(watch_shelf::browse).head(watch_shelf::available),
        )
        .route("/v2/watch-review/activity", get(watch_shelf::activity))
        .route("/v2/watch-review/scene", post(scene_coach::coach))
        .route(
            "/v2/watch-review/knowledge",
            get(watch_selection::get_knowledge_status)
                .put(watch_selection::put_knowledge),
        )
        .route("/v2/watch-review/{id}", put(watch_review::rate))
        .route(
            "/v2/watch-review/{id}/targets",
            get(watch_review::saved_targets).post(watch_review::add_targets),
        )
        .route(
            "/v2/watch-review/{id}/screenshot",
            get(watch_review::screenshot),
        )
        .route(
            "/v2/episodes/{tmdb}/{season}/{episode}/targets",
            get(targets::get_episode_targets),
        )
        .route("/v2/targets/check", post(targets::check_targets))
        .route(
            "/v2/shows/{tmdb}/season/{season}/targets",
            get(targets::get_season_targets),
        )
        .route("/v2/info", get(routes::info))
        // Sync: idempotent batch ingest (push-only — clients never pull).
        .route("/v2/events", post(routes::post_events))
        // Playback exposure for Drive-sourced episodes (web/phone have no
        // daemon to tokenize the line) — the cloud tokenizes + ingests.
        .route("/v2/events/heard", post(routes::post_heard))
        .route("/v2/events/heard-once", post(routes::post_heard_once))
        // Read/write contract (Level-2): the cloud is the sole source of truth
        // + Level-2 engine; web AND desktop read words from here. More
        // endpoints (synthesis, word detail, stats) follow the same shape.
        .route("/v2/words/{lang}/report", get(routes::get_words_report))
        .route("/v2/words/{lang}/buckets", get(routes::get_words_buckets))
        // Fold this user+language's projection now, so the first gloss of a
        // video doesn't pay ~20s for it. See
        // docs/cloud-api/post-words-lang-warm.md.
        .route("/v2/words/{lang}/warm", post(routes::post_words_warm))
        // Lexical coverage by frequency band (SV-22). Separate from /report,
        // which is a hot path on every gloss decision.
        .route(
            "/v2/words/{lang}/distribution",
            get(routes::get_words_distribution),
        )
        .route("/v2/words/mark-known", post(routes::post_mark_known))
        // SV-20 reviewer: urgency-ranked sessions, the SV-22 overview
        // histogram, and the per-lemma proficiency map that drives the
        // extension's glossing decision. Ratings flow through POST /v2/events
        // (the `reviews` stream) — no dedicated write route.
        .route("/v2/review/{lang}/session", get(routes::get_review_session))
        .route(
            "/v2/review/{lang}/overview",
            get(routes::get_review_overview),
        )
        .route(
            "/v2/words/{lang}/proficiency",
            get(routes::get_words_proficiency),
        )
        .route("/v2/words/{lang}/list", get(routes::get_words_list))
        .route("/v2/words/{lang}/history", post(word_history::history))
        .route("/v2/words/{lang}/history/clear", post(word_history::clear))
        // The per-line glossing decision (SV-40): lemmatize server-side, then
        // decide + translate in one round trip. Replaces the extension's
        // surface-keyed local filter, which could never match a conjugation
        // against a lemma-keyed known set.
        .route("/v2/gloss", post(gloss::post_gloss))
        .route("/v2/episode-recall/{key}", post(routes::episode_recall))
        .route("/v2/stats/personal", get(routes::personal_stats))
        // Engaged learning time (SV-21). UTC buckets only — day cutoffs are
        // the client's job, where the real timezone lives.
        .route("/v2/stats/engagement", get(routes::get_stats_engagement))
        .route("/v2/history/sessions", get(routes::get_session_history))
        // Show artwork for the Re-listen grid (SV-22). Cached globally —
        // a poster is a fact about the show, not about a user.
        .route("/v2/posters", get(routes::get_posters))
        // Mutable per-user settings (LWW) — the one deliberate exception to the
        // append-only event model. Roams UI prefs (e.g. audioSync) across
        // devices.
        .route("/v2/settings", get(routes::get_settings))
        .route("/v2/settings/{key}", put(routes::put_setting))
        .route(
            "/v2/settings/{key}/if-version",
            put(routes::put_setting_if_version),
        )
        // Per-episode re-listen resume points (LWW, like settings) — so the
        // phone picks up where the desktop stopped, and vice versa.
        .route(
            "/v2/playback-positions/{episode_key}",
            get(routes::get_playback_position)
                .put(routes::put_playback_position),
        )
        // The user's own third-party API keys (SV-30): OpenSubtitles today.
        // Their credentials, roamed to their own clients — see keys.rs for
        // why GET returns the raw key and why this is not constraint #4.
        .route(
            "/v2/api-keys",
            get(keys::get_api_keys).post(keys::post_api_key),
        )
        .route("/v2/api-keys/{id}", delete(keys::delete_api_key))
        // Media selector (SV-30, widened to films SV-48): TMDB metadata for
        // the picker, then the client-driven staging pipeline — one
        // subtitles call per episode/film (or a parse call for uploaded
        // files), payloads held by the client and posted to
        // /v2/media/simulate. Nothing cached server-side (subtitle text).
        .route("/v2/media/search", get(shows::get_media_search))
        .route(
            "/v2/media/tv/{tmdb_id}/season/{season_number}",
            get(shows::get_show_season),
        )
        .route("/v2/media/movie/{tmdb_id}", get(shows::get_media_movie))
        .route("/v2/media/subtitles", post(shows::post_media_subtitles))
        .route(
            "/v2/media/parse-subtitles",
            post(shows::post_parse_subtitles).layer(
                axum::extract::DefaultBodyLimit::max(shows::PARSE_BODY_LIMIT),
            ),
        )
        .route(
            "/v2/media/simulate",
            post(shows::post_simulate).layer(
                axum::extract::DefaultBodyLimit::max(
                    shows::SIMULATE_BODY_LIMIT,
                ),
            ),
        )
        .route("/v2/media/simulations", get(shows::get_simulations))
        .route(
            "/v2/media/simulations/{id}",
            get(shows::get_simulation).delete(shows::delete_simulation),
        )
        // Legacy `/v2/shows/*` aliases (SV-30, pre-SV-48 shape). Shipped
        // desktop builds call these and must keep working byte-identically —
        // same handlers as their /v2/media/* equivalents (season/parse/
        // simulate/simulations/delete are UNCHANGED shape, so they share the
        // exact same handler function; search/subtitles differ in request
        // shape — TV-only, no `mediaType` — so they get their own thin
        // handlers that build the same query and delegate). Remove only once
        // every such build is ≥ 0.53 — the release that introduced
        // /v2/media/*, and so the first whose clients stop needing these
        // aliases (tracked separately, see
        // docs/architecture/decisions/2026-08-29-media-simulation-design.md's
        // Risks section).
        .route("/v2/shows/search", get(shows::get_shows_search))
        .route(
            "/v2/shows/{tmdb_id}/season/{season_number}",
            get(shows::get_show_season),
        )
        .route(
            "/v2/shows/episode-subtitles",
            post(shows::post_episode_subtitles),
        )
        .route(
            "/v2/shows/parse-subtitles",
            post(shows::post_parse_subtitles).layer(
                axum::extract::DefaultBodyLimit::max(shows::PARSE_BODY_LIMIT),
            ),
        )
        .route(
            "/v2/shows/simulate",
            post(shows::post_simulate).layer(
                axum::extract::DefaultBodyLimit::max(
                    shows::SIMULATE_BODY_LIMIT,
                ),
            ),
        )
        .route("/v2/shows/simulations", get(shows::get_simulations))
        .route(
            "/v2/shows/simulations/{id}",
            get(shows::get_simulation).delete(shows::delete_simulation),
        )
        // AI proxy (SV-16): the cloud holds every LLM/DeepL key and runs the
        // multi-provider fallback chain, so no key lives in any client. `chat`
        // is the daemon's segmentation/enrichment transport; `translate` is the
        // DeepL-first path for glossing/single-word translation.
        .route("/v2/ai/chat", post(ai::chat))
        .route("/v2/ai/research", post(ai::research))
        .route("/v2/ai/translate", post(ai::translate))
        // Push-to-talk speech for scene practice (SV-10). Raw audio body; see
        // stt.rs for why this is a scoped exception to hard constraint #1.
        .route(
            "/v2/ai/transcribe",
            post(stt_route::transcribe).layer(
                axum::extract::DefaultBodyLimit::max(stt::MAX_AUDIO_BYTES),
            ),
        )
        // Saved scenes (SV-10): metadata in Postgres, transcript in object
        // storage. See chat.rs for why the two are split.
        .route(
            "/v2/chat/sessions",
            post(chat::post_session).get(chat::get_sessions),
        )
        .route("/v2/chat/sessions/{id}/turns", post(chat::post_turn))
        .route(
            "/v2/chat/sessions/{id}",
            get(chat::get_session).delete(chat::delete_session),
        )
        // Google Drive token broker (audio sync). The callback is the second
        // UNauthenticated route: it is Google redirecting the user's browser,
        // authenticated by its single-use `state` row instead of a JWT.
        .route("/v2/drive/oauth/start", post(drive::post_oauth_start))
        .route("/v2/drive/oauth/callback", get(drive::get_oauth_callback))
        .route("/v2/drive/confirm", post(drive::post_confirm))
        .route("/v2/drive/token", get(drive::get_token))
        .route("/v2/drive/status", get(drive::get_status))
        .route("/v2/drive", delete(drive::delete_drive))
        .layer(tower_http::compression::CompressionLayer::new())
        .layer(cors_layer())
        // Outermost: EVERY response — success, error, CORS preflight — leaves
        // with `Cache-Control: no-store` (see `stamp_no_store`).
        .layer(axum::middleware::map_response(
            |r: axum::response::Response| async { stamp_no_store(r) },
        ))
        .with_state(state)
}

/// Stamp `Cache-Control: no-store` on a response. The Firebase `/v2` proxy
/// fronts this API with a CDN that may cache responses lacking cache headers
/// (keyed per encoding/origin variant) — during one bad deploy window it
/// cached transient 404s and kept serving them to browsers after the fix.
/// API responses are per-user and never cacheable; say so on every response.
fn stamp_no_store(
    mut response: axum::response::Response,
) -> axum::response::Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// Firebase Hosting origins this project owns — the live site and its ephemeral
/// preview channels, https only. Anchored on the exact site id so lookalikes
/// (`https://savi-languages-prod.evil.com`, `https://x.evil.web.app`) never
/// match. CORS is NOT access control: every `/v2` route still requires a valid
/// Supabase JWT. This only lets our own browser frontends read cross-origin
/// responses — e.g. a web PREVIEW channel talking to a PR's tagged backend
/// revision, which can't be reached through the same-origin Firebase proxy.
fn is_allowed_web_origin(origin: &str) -> bool {
    const SITE: &str = "savi-languages-prod";
    for suffix in [".web.app", ".firebaseapp.com"] {
        // Live channel: https://savi-languages-prod.web.app
        if origin == format!("https://{SITE}{suffix}") {
            return true;
        }
        // Preview channels: https://savi-languages-prod--<channel>.web.app,
        // where <channel> is a single DNS label (no dot) — so an injected
        // sub-subdomain like `--x.evil.web.app` fails the no-dot check.
        if let Some(rest) = origin.strip_prefix(&format!("https://{SITE}--")) {
            if let Some(channel) = rest.strip_suffix(suffix) {
                if !channel.is_empty() && !channel.contains('.') {
                    return true;
                }
            }
        }
    }
    false
}

/// Scoped CORS for our own web frontends. Deliberately WITHOUT
/// `allow_credentials`: auth is a Bearer header token, not a cookie, so there
/// is no ambient credential to ride — a stray allowed origin can at worst read
/// unauthenticated responses, never act as a signed-in user. Enabling
/// credentials alongside any origin broadening would turn this into an
/// account-takeover vector; revisit ONLY if auth ever moves to cookies.
fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin: &HeaderValue, _parts| {
            origin.to_str().map(is_allowed_web_origin).unwrap_or(false)
        }))
        .allow_methods([
            Method::GET,
            Method::HEAD,
            Method::POST,
            Method::PUT,
            Method::DELETE,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
        .expose_headers([header::RETRY_AFTER])
}

#[cfg(test)]
mod no_store_tests {
    use super::*;

    #[test]
    fn every_response_is_stamped_no_store() {
        let response = stamp_no_store(axum::response::Response::new(
            axum::body::Body::empty(),
        ));
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
    }
}

#[cfg(test)]
mod cors_tests {
    use super::{cors_layer, is_allowed_web_origin};

    #[tokio::test]
    async fn preview_can_read_retry_after_from_a_service_unavailable() {
        use axum::body::Body;
        use axum::http::{header, Request, StatusCode};
        use axum::routing::get;
        use axum::Router;
        use tower::ServiceExt;

        let app = Router::new()
            .route(
                "/v2/settings",
                get(|| async {
                    (
                        StatusCode::SERVICE_UNAVAILABLE,
                        [(header::RETRY_AFTER, "2")],
                    )
                }),
            )
            .layer(cors_layer());
        let allowed = "https://savi-languages-prod--pr5-ab12cd.web.app";
        for origin in [allowed, "https://evil.web.app"] {
            let response = app
                .clone()
                .oneshot(
                    Request::get("/v2/settings")
                        .header(header::ORIGIN, origin)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let headers = response.headers();
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(headers[header::RETRY_AFTER], "2");
            assert!(
                !headers.contains_key(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
            );
            if origin == allowed {
                assert_eq!(
                    headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
                    origin
                );
                let exposed = headers[header::ACCESS_CONTROL_EXPOSE_HEADERS]
                    .to_str()
                    .unwrap();
                assert!(exposed.split(',').any(|name| {
                    name.trim().eq_ignore_ascii_case("retry-after")
                }));
            } else {
                assert!(
                    !headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                );
            }
        }
    }

    #[test]
    fn allows_our_live_and_preview_firebase_origins() {
        assert!(is_allowed_web_origin("https://savi-languages-prod.web.app"));
        assert!(is_allowed_web_origin(
            "https://savi-languages-prod.firebaseapp.com"
        ));
        assert!(is_allowed_web_origin(
            "https://savi-languages-prod--pr5-ab12cd.web.app"
        ));
        assert!(is_allowed_web_origin(
            "https://savi-languages-prod--pr5-ab12cd.firebaseapp.com"
        ));
    }

    #[test]
    fn rejects_lookalikes_non_https_and_injection() {
        // lookalike parent domain
        assert!(!is_allowed_web_origin(
            "https://savi-languages-prod.evil.com"
        ));
        // some other project's firebase site
        assert!(!is_allowed_web_origin("https://evil.web.app"));
        // sub-subdomain injected past the suffix (channel must be one label)
        assert!(!is_allowed_web_origin(
            "https://savi-languages-prod--x.evil.web.app"
        ));
        // http, not https
        assert!(!is_allowed_web_origin("http://savi-languages-prod.web.app"));
        // prefix must be exact — no extra chars before the dot or the `--`
        assert!(!is_allowed_web_origin(
            "https://notsavi-languages-prod.web.app"
        ));
        assert!(!is_allowed_web_origin(
            "https://savi-languages-prod-evil.web.app"
        ));
        // empty channel
        assert!(!is_allowed_web_origin(
            "https://savi-languages-prod--.web.app"
        ));
    }
}
