//! Savi daemon: the always-on HTTP server the Tauri shell embeds.
//!
//! Topology (docs/immersion-loop-design.md → Runtime topology): binds the
//! LAN interface, serves the player + episode media, receives events back
//! from the player, runs ingest (condense) and Anki import off the request
//! thread. TLS termination is the shell's concern (axum-server +
//! mkcert-issued cert for a stable mDNS hostname); tests run plain HTTP.
//!
//! Auth: every route requires the shared bearer token — either
//! `Authorization: Bearer <token>` or `?token=<token>` (the `<audio>`
//! element cannot set headers). This serves personal audio and accepts
//! writes from anything on the LAN; the token is not optional.

pub mod anki_client;
pub mod capture;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use savi_core::rusqlite;

use axum::extract::{Path, Query, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tower::ServiceExt;
use tower_http::services::ServeFile;

use savi_core::analyzer::Analyzer;
use savi_core::condense::{self, Sidecar};
use savi_core::store::EventStore;
use savi_core::synthesis::{synthesize, EpisodeSynthesis};
use savi_core::vocab::{Bucket, WordEvent};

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
}

fn default_lang() -> String {
    "ja".into()
}

fn default_anki_url() -> String {
    "http://127.0.0.1:8765".into()
}

pub struct AppState {
    pub store: Mutex<EventStore>,
    pub analyzers: HashMap<String, Arc<dyn Analyzer>>,
    pub config: ServerConfig,
}

impl AppState {
    /// Production state: opens the store and registers the Japanese
    /// analyzer (embedded dictionary — built once, shared).
    pub fn new(config: ServerConfig) -> Result<Arc<Self>, ApiError> {
        let store = EventStore::open(&config.db_path)
            .map_err(|e| ApiError::internal(format!("open store: {e}")))?;
        let mut analyzers: HashMap<String, Arc<dyn Analyzer>> = HashMap::new();
        let ja = savi_core::analyzer::JaAnalyzer::new()
            .map_err(|e| ApiError::internal(format!("load ja analyzer: {e}")))?;
        analyzers.insert("ja".into(), Arc::new(ja));
        Ok(Arc::new(Self { store: Mutex::new(store), analyzers, config }))
    }

    fn analyzer(&self, lang: &str) -> Result<Arc<dyn Analyzer>, ApiError> {
        self.analyzers.get(lang).cloned().ok_or_else(|| {
            ApiError::bad_request(format!("no analyzer registered for language '{lang}'"))
        })
    }

    fn sidecar_path(&self, id: &str) -> PathBuf {
        self.config.library_dir.join(format!("{id}.sidecar.json"))
    }

    fn audio_path(&self, id: &str) -> PathBuf {
        self.config.library_dir.join(format!("{id}.m4a"))
    }

    fn load_sidecar(&self, id: &str) -> Result<Sidecar, ApiError> {
        if !valid_id(id) {
            return Err(ApiError::bad_request("invalid episode id"));
        }
        let raw = std::fs::read_to_string(self.sidecar_path(id))
            .map_err(|_| ApiError::not_found(format!("episode '{id}' not found")))?;
        serde_json::from_str(&raw)
            .map_err(|e| ApiError::internal(format!("corrupt sidecar for '{id}': {e}")))
    }

    fn episode_lang(&self, sidecar: &Sidecar) -> String {
        sidecar.lang.clone().unwrap_or_else(|| self.config.default_lang.clone())
    }
}

/// Episode ids are file stems — same traversal guard as condense.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains("..")
}

// ── Errors ───────────────────────────────────────────────────────────────

#[derive(Debug, thiserror::Error)]
#[error("{status}: {message}")]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
}

impl ApiError {
    fn bad_request(m: impl Into<String>) -> Self {
        Self { status: StatusCode::BAD_REQUEST, message: m.into() }
    }
    fn not_found(m: impl Into<String>) -> Self {
        Self { status: StatusCode::NOT_FOUND, message: m.into() }
    }
    fn internal(m: impl Into<String>) -> Self {
        Self { status: StatusCode::INTERNAL_SERVER_ERROR, message: m.into() }
    }
    fn upstream(m: impl Into<String>) -> Self {
        Self { status: StatusCode::BAD_GATEWAY, message: m.into() }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Json(serde_json::json!({ "error": self.message }));
        (self.status, body).into_response()
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        ApiError::internal(format!("store: {e}"))
    }
}

// ── Router ───────────────────────────────────────────────────────────────

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/health", get(|| async { Json(serde_json::json!({"ok": true})) }))
        .route("/api/episodes", get(list_episodes))
        .route("/api/episodes/{id}", get(get_episode))
        .route("/api/episodes/{id}/audio", get(get_audio))
        .route("/api/episodes/{id}/synthesis", get(get_synthesis))
        .route("/api/events/heard", post(post_heard))
        .route("/api/events/flag", post(post_flag))
        .route("/api/words/mark-known", post(post_mark_known))
        .route("/api/words/{lang}/report", get(get_words_report))
        .route("/api/ingest", post(post_ingest))
        .route("/api/anki/decks", get(get_anki_decks))
        .route("/api/anki/import", post(post_anki_import))
        .layer(middleware::from_fn_with_state(state.clone(), auth))
        .with_state(state)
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
            let spa = tower_http::services::ServeDir::new(&dir).fallback(ServeFile::new(index));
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
    let app = build_app(state, static_dir);
    match tls {
        Some((cert, key)) => {
            let config = axum_server::tls_rustls::RustlsConfig::from_pem_file(cert, key).await?;
            axum_server::bind_rustls(addr, config).serve(app.into_make_service()).await?;
        }
        None => {
            axum_server::bind(addr).serve(app.into_make_service()).await?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

/// Bearer-token auth: header preferred; `?token=` accepted because the
/// `<audio>` element can't set headers.
async fn auth(
    State(state): State<Arc<AppState>>,
    Query(q): Query<TokenQuery>,
    req: Request,
    next: Next,
) -> Response {
    let expected = state.config.token.as_str();
    let header_ok = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|t| t == expected)
        .unwrap_or(false);
    let query_ok = q.token.as_deref() == Some(expected);

    if header_ok || query_ok {
        next.run(req).await
    } else {
        ApiError { status: StatusCode::UNAUTHORIZED, message: "missing or wrong token".into() }
            .into_response()
    }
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
}

async fn list_episodes(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let mut episodes = Vec::new();
    let entries = std::fs::read_dir(&state.config.library_dir)
        .map_err(|e| ApiError::internal(format!("library dir: {e}")))?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".sidecar.json") else { continue };
        let Ok(sidecar) = state.load_sidecar(id) else { continue };
        episodes.push(EpisodeSummary {
            id: id.to_string(),
            title: sidecar.title.clone(),
            lang: sidecar.lang.clone(),
            line_count: sidecar.lines.len(),
            duration_ms: sidecar.lines.last().map(|l| l.end_ms).unwrap_or(0),
        });
    }
    episodes.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(Json(serde_json::json!({ "episodes": episodes })))
}

async fn get_episode(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Sidecar>, ApiError> {
    Ok(Json(state.load_sidecar(&id)?))
}

async fn get_audio(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    req: Request,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let path = state.audio_path(&id);
    if !path.exists() {
        return Err(ApiError::not_found(format!("audio for '{id}' not found")));
    }
    // ServeFile handles Range requests (scrubbing on iOS Safari needs 206s).
    let res = ServeFile::new(path)
        .oneshot(req)
        .await
        .map_err(|e| ApiError::internal(format!("serve audio: {e}")))?;
    Ok(res.into_response())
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

/// Playback exposure: ALL reportable lemmas in the line get a `heard`
/// event — the projection shields Known lemmas, and complete exposure data
/// is what makes ear-time stats possible. (Only FLAG fan-out filters
/// Known, per the design.)
async fn post_heard(
    State(state): State<Arc<AppState>>,
    Json(body): Json<HeardBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let sidecar = state.load_sidecar(&body.episode_id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let line = sidecar
        .lines
        .iter()
        .find(|l| l.index == body.line_id)
        .ok_or_else(|| ApiError::not_found(format!("line {} not in episode", body.line_id)))?;

    let source = Some(format!("episode:{}:line:{}", body.episode_id, body.line_id));
    let store = state.store.lock().unwrap();
    let mut n = 0u64;
    for token in analyzer.reportable_lemmas(&line.text) {
        store.insert_word_event(&WordEvent::heard(&lang, &token.lemma, source.clone()))?;
        n += 1;
    }
    Ok(Json(serde_json::json!({ "lemmas": n })))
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
    Json(body): Json<FlagBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let sidecar = state.load_sidecar(&body.episode_id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let line = sidecar
        .lines
        .iter()
        .find(|l| l.index == body.line_id)
        .ok_or_else(|| ApiError::not_found(format!("line {} not in episode", body.line_id)))?;

    let source = Some(format!("episode:{}:line:{}", body.episode_id, body.line_id));
    let store = state.store.lock().unwrap();
    let mut flagged = Vec::new();
    for token in analyzer.reportable_lemmas(&line.text) {
        let bucket = store.bucket_of(&lang, &token.lemma)?;
        if bucket == Some(Bucket::Known) {
            continue;
        }
        store.insert_word_event(&WordEvent::flagged(&lang, &token.lemma, source.clone()))?;
        flagged.push(FlaggedLemma { lemma: token.lemma, reading: token.reading, bucket });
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
    Json(body): Json<MarkKnownBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let store = state.store.lock().unwrap();
    store.insert_word_event(&WordEvent::marked_known(&body.lang, &body.lemma))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Global word-state view: bucket + word-box lemmas with exposure counts
/// and graduation candidacy — the surface the graduate-confirm UI reads.
async fn get_words_report(
    State(state): State<Arc<AppState>>,
    Path(lang): Path<String>,
) -> Result<Json<savi_core::vocab::BucketReport>, ApiError> {
    let store = state.store.lock().unwrap();
    Ok(Json(store.bucket_report(&lang)?))
}

// ── Synthesis ────────────────────────────────────────────────────────────

async fn get_synthesis(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<EpisodeSynthesis>, ApiError> {
    let sidecar = state.load_sidecar(&id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let lines: Vec<(u32, String)> =
        sidecar.lines.iter().map(|l| (l.index as u32, l.text.clone())).collect();
    let store = state.store.lock().unwrap();
    let report = synthesize(&store, analyzer.as_ref(), &id, &lines)?;
    Ok(Json(report))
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
    Json(body): Json<IngestBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let library = state.config.library_dir.clone();
    let id = body.episode_id.clone();
    let output = tokio::task::spawn_blocking(move || {
        condense::condense(&body.subtitle_path, &body.audio_path, &library, &id)
    })
    .await
    .map_err(|e| ApiError::internal(format!("ingest task: {e}")))?
    .map_err(|e| ApiError::bad_request(format!("condense: {e}")))?;

    // Patch sidecar metadata (read-modify-write; struct is Deserialize).
    let mut sidecar = state.load_sidecar(&body.episode_id)?;
    if body.title.is_some() {
        sidecar.title = body.title;
    }
    sidecar.lang = body.lang.or(Some(state.config.default_lang.clone()));
    let pretty = serde_json::to_string_pretty(&sidecar)
        .map_err(|e| ApiError::internal(format!("sidecar rewrite: {e}")))?;
    std::fs::write(state.sidecar_path(&body.episode_id), pretty)
        .map_err(|e| ApiError::internal(format!("sidecar write: {e}")))?;

    Ok(Json(serde_json::json!({
        "audioPath": output.audio_path,
        "sidecarPath": output.sidecar_path,
        "totalLines": output.total_lines,
        "keptDurationMs": output.kept_duration_ms,
        "sourceDurationMs": output.source_duration_ms,
    })))
}

// ── Anki ─────────────────────────────────────────────────────────────────

async fn get_anki_decks(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let url = state.config.anki_url.clone();
    let decks = tokio::task::spawn_blocking(move || anki_client::deck_names(&url))
        .await
        .map_err(|e| ApiError::internal(format!("anki task: {e}")))?
        .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;
    Ok(Json(serde_json::json!({ "decks": decks })))
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AnkiImportBody {
    lang: String,
    deck: String,
    word_field: String,
}

async fn post_anki_import(
    State(state): State<Arc<AppState>>,
    Json(body): Json<AnkiImportBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let analyzer = state.analyzer(&body.lang)?;
    let url = state.config.anki_url.clone();
    let deck = body.deck.clone();
    let (notes, cards) = tokio::task::spawn_blocking(move || anki_client::fetch_deck(&url, &deck))
        .await
        .map_err(|e| ApiError::internal(format!("anki task: {e}")))?
        .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;

    let spec = savi_core::anki::ImportSpec {
        lang: body.lang.clone(),
        deck: body.deck.clone(),
        word_field: body.word_field.clone(),
    };
    let lemmatize = |cleaned: &str| {
        analyzer.reportable_lemmas(cleaned).first().map(|t| t.lemma.clone())
    };
    let outcome = savi_core::anki::build_seed_events(&spec, &notes, &cards, lemmatize);

    let store = state.store.lock().unwrap();
    let inserted = savi_core::anki::apply_seed(&store, &outcome.events)?;
    Ok(Json(serde_json::json!({ "report": outcome.report, "inserted": inserted })))
}

#[cfg(test)]
mod tests;
