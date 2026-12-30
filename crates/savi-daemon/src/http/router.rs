use super::*;

/// The desktop webview's own origins: `tauri://localhost` (macOS, Linux),
/// `http(s)://tauri.localhost` (WebView2 on Windows), and the dev server
/// (`devUrl` in tauri.conf.json).
pub const WEBVIEW_ORIGINS: [&str; 4] = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
];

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
        .route("/v2/library/recent-episodes", get(recent_episodes::recent))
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
