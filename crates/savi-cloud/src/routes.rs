//! HTTP handlers. Sync endpoints store/serve raw events; read endpoints fetch
//! a user's streams and project them through savi-core's Level-2 functions.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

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

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::posters::PosterRow;
use crate::store::{PlaybackPositionRow, SettingRow};
use crate::AppState;
use crate::{savi_info, savi_notice, savi_warn};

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

const HEARD_KEY_PREFIX: &str = "savi.heard.v1:";

/// `POST /v2/events` — idempotent batch ingest for the authenticated user.
pub async fn post_events(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(batch): Json<EventBatch>,
) -> ApiResult<Json<PushResponse>> {
    // The server derives listened-token IDs. Client batches cannot claim them.
    if batch
        .encounters
        .iter()
        .map(|e| &e.id)
        .chain(batch.actions.iter().map(|a| &a.id))
        .chain(batch.sessions.iter().map(|s| &s.id))
        .chain(batch.reviews.iter().map(|r| &r.id))
        .any(|id| id.starts_with(HEARD_KEY_PREFIX))
    {
        return Err(ApiError::bad_request("reserved playback ID"));
    }
    Ok(Json(ingest(&state, &user, batch).await?))
}

/// Store a batch and drop this user's cached projections IF anything actually
/// landed (SV-26).
///
/// The `stored` check is load-bearing, not an optimisation: ingest is
/// idempotent on the client UUID (`ON CONFLICT DO NOTHING`), so a replayed
/// batch — which the push-only sync protocol makes routine — stores zero rows
/// and changes no projection. Keying invalidation off the request ARRIVING
/// would re-fold the whole history on every retry.
pub(crate) async fn ingest(
    state: &Arc<AppState>,
    user: &str,
    batch: EventBatch,
) -> Result<PushResponse, ApiError> {
    let changes_knowledge =
        batch.actions.iter().any(crate::store::is_word_correction);
    let response = state.store.ingest(user, batch).await?;
    if response.stored > 0 {
        state.deck_cache.invalidate_user(user);
        if changes_knowledge {
            state.deck_cache.invalidate_knowledge(user);
        }
    }
    Ok(response)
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
    // SV-26: the shared fold, not a private replay of the whole history.
    let projections = projections(&state, &user, &lang).await?;
    Ok(Json(savi_core::vocab::report_from_aggs(&projections.aggs)))
}

/// Whether an ambient bundle id belongs to one of the user's deliberate apps
/// (case already folded by the callers).
///
use crate::store::is_deliberate_bundle;

/// Longest quiet stretch between two audible runs of a deliberate-practice app
/// that still counts as the same sitting.
///
/// The daemon already credits thinking pauses up to a minute inside a run; a
/// longer think closes the run and the time between rows vanished. Drill apps
/// are exactly the apps where that loss is systematic — a Rosetta exercise is
/// a short prompt, a long think, an answer — so for apps the user has NAMED as
/// practice, the stats read credits inter-run gaps up to this bound. Ten
/// minutes: long enough for a hard exercise or a sip of coffee, short enough
/// that walking away reads as walking away.
const DELIBERATE_GAP_BRIDGE_MS: i64 = 10 * 60_000;

/// Synthesize practice-time rows for the gaps between consecutive ambient runs
/// of the user's deliberate apps (see [`DELIBERATE_GAP_BRIDGE_MS`]). Read-time
/// only — the synthetic rows are folded like any others and never stored, so
/// changing the list (or this rule) reinterprets history rather than rewriting
/// it. Gap rows carry no speech stats: nothing was heard in them, and measured
/// WPM must stay a statement about transcribed speech.
fn bridge_deliberate_gaps(
    raw: &[EngagementSession],
    deliberate: &[String],
) -> Vec<EngagementSession> {
    let mut by_source: BTreeMap<&str, Vec<&EngagementSession>> =
        BTreeMap::new();
    for s in raw {
        if s.kind != ActivityKind::Ambient {
            continue;
        }
        let Some(src) = s.source.as_deref() else {
            continue;
        };
        let Some(bundle) = src.strip_prefix("ambient:") else {
            continue;
        };
        if is_deliberate_bundle(&bundle.to_ascii_lowercase(), deliberate) {
            by_source.entry(src).or_default().push(s);
        }
    }

    let mut out = Vec::new();
    for (src, mut list) in by_source {
        list.sort_by_key(|s| s.started_at_ms);
        for pair in list.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let gap = b.started_at_ms - a.ended_at_ms;
            if gap <= 0 || gap > DELIBERATE_GAP_BRIDGE_MS {
                continue;
            }
            out.push(EngagementSession {
                // Synthetic and read-only — the id never reaches storage; it
                // only has to be distinct within this response.
                id: format!("bridge:{src}:{}", a.ended_at_ms),
                kind: ActivityKind::Flashcard,
                lang: a.lang.clone(),
                source: Some(src.to_string()),
                engaged_ms: gap,
                started_at_ms: a.ended_at_ms,
                ended_at_ms: b.started_at_ms,
                tz_offset_min: a.tz_offset_min,
                speaking_ms: None,
                spoken_token_count: None,
                gloss_mode: None,
                created_at_ms: a.ended_at_ms,
            });
        }
    }
    out
}

/// The user's deliberate-practice app list, lowercased.
///
/// Stored as a COMMA-SEPARATED STRING, not an array: the SV-16 settings
/// decomposition flattens values into typed scalar leaves and rejects arrays
/// outright (`flatten` returns an error for them).
async fn deliberate_apps(state: &Arc<AppState>, user: &str) -> Vec<String> {
    let Ok(settings) = state.store.settings(user).await else {
        return Vec::new();
    };
    let Some(row) = settings.get("engagement") else {
        return Vec::new();
    };
    let raw = row
        .value
        .get("deliberateApps")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    raw.split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Longest window the stats read will serve. The only unbounded-work surface
/// here, so it gets an explicit ceiling rather than a promise of good clients.
const MAX_STATS_WINDOW_MS: i64 = 730 * 86_400_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngagementQuery {
    /// Optional language filter; omitted = every language.
    lang: Option<String>,
    /// Window start, epoch ms (UTC), inclusive.
    from_ms: i64,
    /// Window end, epoch ms (UTC), exclusive.
    to_ms: i64,
    /// Bucket width in ms. Defaults to 15 minutes; see the response docs for
    /// why that specific grain.
    bucket_ms: Option<i64>,
}

/// `source` prefix of a date-only Netflix import session
/// (`import:netflix:<tmdb>:<episode>:<YYYY-MM-DD>:<record>`). Never a
/// measured bucket — see `EngagementReport::imported_days`.
const IMPORT_SOURCE_PREFIX: &str = "import:netflix:";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDay {
    date: String,
    estimated_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngagementReport {
    /// Date-only runtime estimates; never part of measured buckets, speech, or
    /// streaks.
    imported_days: Vec<ImportedDay>,
    /// Sparse `(bucketStart, kind)` totals — empty buckets are absent.
    buckets: Vec<EngagementBucket>,
    bucket_ms: i64,
    /// Totals across the window, by kind.
    totals: EngagementByKind,
    /// Heaviest provenances in the window (what the time went to).
    top_sources: Vec<SourceTotal>,
    /// Speech-exposure sums by kind (SV-30 measured WPM). Sessions without
    /// stats contribute nothing here — a zero sum means "no data", and the
    /// client must not read it as 0 WPM.
    speech: SpeechByKind,
}

/// `GET /v2/stats/engagement` — engaged learning time, in **UTC buckets**.
///
/// This endpoint deliberately performs no calendar arithmetic and returns no
/// date arithmetic for measured time. It takes a half-open window of UTC
/// instants and answers with fixed-width UTC buckets; the CLIENT cuts local
/// days out of those with a real IANA timezone. That is the only layer that can
/// get DST, half-hour zones, and historical rule changes right — and doing it
/// here would mean shipping a tzdata copy inside the binary that silently goes
/// stale between deploys.
///
/// The default 15-minute grain is what makes that division lossless: every UTC
/// offset in real-world use is a whole multiple of 15 minutes (+05:30 India,
/// +05:45 Nepal, +12:45 Chatham), so any local midnight falls exactly on a
/// bucket boundary.
pub async fn get_stats_engagement(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<EngagementQuery>,
) -> ApiResult<Json<EngagementReport>> {
    if q.to_ms <= q.from_ms {
        return Err(ApiError::bad_request("toMs must be greater than fromMs"));
    }
    if q.to_ms.checked_sub(q.from_ms).unwrap_or(i64::MAX) > MAX_STATS_WINDOW_MS
    {
        return Err(ApiError::bad_request("window too large (max 730 days)"));
    }
    let bucket_ms = q.bucket_ms.unwrap_or(DEFAULT_BUCKET_MS);
    if bucket_ms <= 0 {
        return Err(ApiError::bad_request("bucketMs must be positive"));
    }

    // Pre-aggregated in the STORE to (bucket, kind, source) — Postgres returns
    // a few hundred rows instead of every session. The folds below are
    // untouched: `bucket_over` attributes a session wholly to its
    // `started_at_ms` bucket, and all four are sums keyed on subsets of that
    // grain, so they cannot tell a group from the rows it replaces.
    //
    // Measured first (`savi-core/tests/engagement_scale.rs`): 200k sessions
    // fold in 21ms, so the projection was never the cost — transferring ~10MB
    // of rows out of Postgres was. That is also why this is a query change and
    // not the rollup TABLE originally sketched: there is no CPU to save, and a
    // materialised table would have bought staleness and a migration for it.
    //
    // Two reads, not one: the imports are read over a window padded a day
    // either side, so a date-only import keeps its recorded calendar date when
    // the viewer changes timezone (clients trim `importedDays` by DATE). The
    // measured window cannot be cut out of that padded rollup after the fact —
    // filtering on synthetic bucket starts would drop valid sessions in a
    // partial first bucket — and the padded read must not transfer the whole
    // rollup a second time to keep a handful of import groups (SV-49), so it
    // is filtered to the import prefix in the STORE.
    let (measured, imported_groups) = tokio::try_join!(
        state.store.sessions_rolled_up(
            &user,
            q.lang.as_deref(),
            q.from_ms,
            q.to_ms,
            bucket_ms
        ),
        state.store.sessions_rolled_up_by_source_prefix(
            &user,
            q.lang.as_deref(),
            q.from_ms.saturating_sub(86_400_000),
            q.to_ms.saturating_add(86_400_000),
            bucket_ms,
            IMPORT_SOURCE_PREFIX,
        ),
    )?;
    let mut sessions: Vec<_> = measured
        .into_iter()
        .filter(|s| {
            !s.source
                .as_deref()
                .is_some_and(|source| source.starts_with(IMPORT_SOURCE_PREFIX))
        })
        .collect();

    let mut imported: std::collections::BTreeMap<String, i64> =
        Default::default();
    for s in &imported_groups {
        if let Some(date) = s
            .source
            .as_deref()
            .and_then(|source| source.rsplit(':').nth(1))
        {
            if date.len() == 10
                && date.as_bytes()[4] == b'-'
                && date.as_bytes()[7] == b'-'
            {
                *imported.entry(date.to_owned()).or_default() += s.engaged_ms;
            }
        }
    }

    // Per-app reclassification (founder request). The OS tap cannot tell an
    // app that drills you from one playing background music — both are just
    // audio — so the user names the deliberate ones and this re-projects them
    // at READ time. The stored events are untouched: changing the list
    // reinterprets history rather than rewriting it, which is the whole reason
    // Level 2 is recomputed rather than stored.
    let deliberate = deliberate_apps(&state, &user).await;
    if !deliberate.is_empty() {
        for s in sessions.iter_mut() {
            if s.kind != ActivityKind::Ambient {
                continue;
            }
            let Some(bundle) =
                s.source.as_deref().and_then(|x| x.strip_prefix("ambient:"))
            else {
                continue;
            };
            let bundle = bundle.to_ascii_lowercase();
            if is_deliberate_bundle(&bundle, &deliberate) {
                s.kind = ActivityKind::Flashcard;
            }
        }

        // Thinking-time bridging needs the gaps BETWEEN sessions, which the
        // rollup above deliberately erased — so this one case re-reads raw
        // rows. Only when apps are actually named, and only the NAMED apps'
        // ambient rows (SV-49): this used to re-fetch every session in the
        // window to keep a handful, which at ~100 stats reads/day × ~1,050
        // rows was ~24 MB/day of egress the response never contained.
        let raw = state
            .store
            .deliberate_ambient_sessions(
                &user,
                q.lang.as_deref(),
                q.from_ms,
                q.to_ms,
                &deliberate,
            )
            .await?;
        sessions.extend(bridge_deliberate_gaps(&raw, &deliberate));
    }

    Ok(Json(EngagementReport {
        imported_days: imported
            .into_iter()
            .map(|(date, estimated_ms)| ImportedDay { date, estimated_ms })
            .collect(),
        buckets: bucket_over(&sessions, bucket_ms),
        bucket_ms,
        totals: totals_over(&sessions),
        top_sources: top_sources_over(&sessions),
        // After the deliberate-apps reclassification above, on purpose: a
        // drilled app's speech lands under flashcard, keeping it out of any
        // watch/relisten WPM average.
        speech: speech_over(&sessions),
    }))
}

/// Bounded raw session history for import reconciliation. No other user's data
/// and no truncated success: an oversized window must be split by the caller.
pub async fn get_session_history(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<EngagementQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let span = q.to_ms.checked_sub(q.from_ms).unwrap_or(i64::MAX);
    if span <= 0 || span > 31 * 86_400_000 {
        return Err(ApiError::bad_request(
            "history windows must be between 1 ms and 31 days",
        ));
    }
    let sessions = state
        .store
        .sessions(&user, q.lang.as_deref(), q.from_ms, q.to_ms)
        .await?;
    if sessions.len() > 50_000 {
        return Err(ApiError::bad_request(
            "too many sessions; request a smaller date window",
        ));
    }
    Ok(Json(serde_json::json!({ "sessions": sessions })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PosterQuery {
    /// Stable grouping key — "netflix:80209013", or "name:<lowercased title>"
    /// for a show with no platform id. The CACHE key.
    show_key: String,
    /// What to search TMDB for. The client sends its already-cleaned display
    /// label: `episodeDisplay.cleanTitle` strips SxxEyy, [CC], .nfimsc and the
    /// Netflix track-label tail, and display naming is the client's job.
    title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PosterResponse {
    /// Ready-to-use CDN URL, or null when nothing matched. A URL, never bytes
    /// — the browser fetches from TMDB's CDN and Savi stays out of the media
    /// path.
    poster_url: Option<String>,
    backdrop_url: Option<String>,
    title: Option<String>,
    year: Option<i32>,
    /// TMDB's id for the match — the join key between a library show and the
    /// show-selector's simulations (SV-30's dynamic speech-speed threshold).
    tmdb_id: Option<i64>,
}

/// TMDB's public image CDN. `w500` is the smallest width that still looks
/// sharp on a 2:3 grid tile at 2x.
const TMDB_IMAGE_BASE: &str = "https://image.tmdb.org/t/p/w500";

/// `GET /v2/posters` — cached show artwork for the Re-listen grid.
///
/// Answers `501` when no TMDB token is configured, exactly like the `/v2/ai`
/// and `/v2/drive` routes; the client then falls back to its generated tile,
/// which is why that tile was built first.
pub async fn get_posters(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Query(q): Query<PosterQuery>,
) -> ApiResult<Json<PosterResponse>> {
    let Some(posters) = state.posters.clone() else {
        return Err(ApiError::not_implemented(
            "poster lookup is not configured",
        ));
    };
    if q.show_key.trim().is_empty() || q.title.trim().is_empty() {
        return Err(ApiError::bad_request("showKey and title are required"));
    }

    let now = now_ms();
    if let Some(row) = state.store.poster_get(&q.show_key).await? {
        // A cached MISS is only trustworthy for the title it was searched
        // with. Show names arrive late and improve — the capture may have
        // stored a sanitized folder before the extension read the real display
        // name — so a DIFFERENT title is new information and gets a fresh
        // lookup rather than waiting out the 7-day miss TTL. Without this, a
        // show that missed once stayed blank for a week even after its name
        // was fixed.
        let same_title =
            row.title.as_deref().map(str::trim).unwrap_or("") == q.title.trim();
        if row.is_fresh(now) && (!row.miss || same_title) {
            return Ok(Json(to_response(&row)));
        }
    }

    // Blocking HTTP off the async runtime, same as the AI routes.
    let title = q.title.clone();
    let found = tokio::task::spawn_blocking(move || posters.search(&title))
        .await
        .map_err(|e| ApiError::internal(format!("poster task: {e}")))?;

    let row = match found {
        Ok(Some(m)) => PosterRow {
            show_key: q.show_key.clone(),
            title: m.title,
            year: m.year,
            poster_path: m.poster_path,
            backdrop_path: m.backdrop_path,
            tmdb_id: Some(m.tmdb_id),
            tmdb_kind: Some(m.kind.to_string()),
            miss: false,
            fetched_at_ms: now,
        },
        Ok(None) => PosterRow {
            show_key: q.show_key.clone(),
            title: Some(q.title.clone()),
            year: None,
            poster_path: None,
            backdrop_path: None,
            tmdb_id: None,
            tmdb_kind: None,
            // Cache the miss: otherwise an unmatched show re-queries TMDB on
            // every render of the grid, forever.
            miss: true,
            fetched_at_ms: now,
        },
        Err(e) => {
            // An upstream failure is NOT a miss — caching it would suppress
            // retries for a week over a transient blip. Answer "no artwork"
            // and leave the cache untouched so the next render tries again.
            savi_warn!("posters: lookup failed for {}: {e}", q.show_key);
            return Ok(Json(PosterResponse {
                poster_url: None,
                backdrop_url: None,
                title: None,
                year: None,
                tmdb_id: None,
            }));
        }
    };

    state.store.poster_put(row.clone()).await?;
    Ok(Json(to_response(&row)))
}

fn to_response(row: &PosterRow) -> PosterResponse {
    PosterResponse {
        poster_url: row
            .poster_path
            .as_deref()
            .map(|p| format!("{TMDB_IMAGE_BASE}{p}")),
        backdrop_url: row
            .backdrop_path
            .as_deref()
            .map(|p| format!("{TMDB_IMAGE_BASE}{p}")),
        title: row.title.clone(),
        year: row.year,
        tmdb_id: row.tmdb_id,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketsResponse {
    /// lemma → bucket (`new` | `word_box` | `known`). Untracked lemmas are
    /// absent.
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
    // SV-26: the shared fold, not a private replay of the whole history.
    let projections = projections(&state, &user, &lang).await?;
    Ok(Json(BucketsResponse {
        buckets: savi_core::vocab::buckets_from_aggs(&projections.aggs),
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarmResponse {
    pub ok: bool,
    /// Whether the projection was ALREADY warm when this call arrived. The
    /// diagnostic that matters: it answers "is the cold start fixed?" by
    /// looking rather than guessing.
    pub cached: bool,
    /// Lemmas in the folded projection — a cheap sanity check that the fold
    /// found real data rather than an empty log.
    pub lemmas: usize,
    pub folded_at_ms: i64,
}

/// `POST /v2/words/{lang}/warm` — fold this user+language's Level-2 projection
/// now, so the next reader doesn't pay for it.
///
/// Exists because `POST /v2/gloss` is called once per subtitle line and the
/// FIRST one used to eat the whole cold fold (~20s against a remote Postgres),
/// which is longer than the extension's 8s budget. The extension fires this
/// once per video bind instead. Deliberately returns no projection data: the
/// caller wants the side effect, not the payload.
///
/// In the `words` namespace rather than under `gloss` because the projection it
/// warms is shared by review, stats and words. POST rather than GET because it
/// performs work and must not be cached in between.
pub async fn post_words_warm(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
) -> ApiResult<Json<WarmResponse>> {
    let lang = base_lang(&lang);
    // Probed BEFORE the fold, or it would always report `true`.
    let cached = state.deck_cache.get(&user, &lang, now_ms()).is_some();
    let projections = projections(&state, &user, &lang).await?;
    Ok(Json(WarmResponse {
        ok: true,
        cached,
        lemmas: projections.aggs.len(),
        folded_at_ms: projections.folded_at_ms,
    }))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BandCoverage {
    /// 1-based; band 1 is the commonest 1000 words of the source corpus.
    band: u32,
    /// e.g. "1–1000" — the RANK range, which is what the band means.
    label: String,
    /// The bin's half-open rank interval, `[start_rank, end_rank)`. Sent
    /// explicitly so the client can draw a real histogram — ticks on the bin
    /// EDGES — without re-deriving `BAND_SIZE`, which would silently mislabel
    /// every axis the day that constant changes. `0`/`0` on the off-list row,
    /// which has no position on the rank axis.
    start_rank: u32,
    end_rank: u32,
    /// Distinct reportable lemmas the band actually contains. The denominator:
    /// far below 1000, because function words are filtered out.
    total: u32,
    known: u32,
    word_box: u32,
    new: u32,
    /// Banded lemmas with no evidence at all — the room left to grow, and the
    /// whole point of showing a denominator.
    untracked: u32,
}

/// Fallback windows when the client sends no cutoffs: rolling 24-hour
/// multiples. Correct only as a default for a caller that has no timezone —
/// `curl`, an older client — and NOT what "today" means to a person.
const GAIN_WINDOWS_DAYS: [i64; 4] = [1, 7, 30, 90];

/// Most cutoffs one request may ask for. Each costs a replay of the log
/// prefix, so this is the bound on that work.
const MAX_GAIN_WINDOWS: usize = 6;

/// Words that ENTERED each bucket during a window.
///
/// Entry, not membership: a word that was `new` at the window start and is
/// `word_box` now counts as learning gained, and does not also count as seen
/// gained. So the three numbers describe movement, and a word contributes to
/// at most one of them per window.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WindowGain {
    /// The instant this window opens — echoed back verbatim so the client can
    /// match a row to the cutoff it asked for. It is the CLIENT that knows
    /// what "today" means, so it is the client that names the window.
    from_ms: i64,
    known: u32,
    word_box: u32,
    new: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistributionQuery {
    /// Comma-separated epoch-ms instants to measure gains from.
    ///
    /// The client computes these from its own local midnights, because a
    /// local day is a calendar fact and this server deliberately performs no
    /// calendar arithmetic — the same contract `GET /v2/stats/engagement`
    /// documents. Rolling 24-hour multiples were the original implementation
    /// and were wrong for exactly the reason that rule exists: at 23:00 a
    /// "Today" window that starts `now - 24h` is mostly yesterday.
    #[serde(default)]
    gains_from: Option<String>,
}

/// Headline counts for the Words tab — the same role the Total/Streak row
/// plays on the Learning Time tab.
///
/// Counted over the user's WHOLE vocabulary, not just the banded part: a word
/// too rare for the frequency list is still a word you know, and a summary
/// that silently excluded it would disagree with the word list underneath it.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WordsSummary {
    known: u32,
    word_box: u32,
    new: u32,
    /// Every lemma with any evidence — the three above summed.
    tracked: u32,
    /// Bucket entries per window, in `GAIN_WINDOWS_DAYS` order.
    gains: Vec<WindowGain>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DistributionResponse {
    /// Headline counts + the last-30-days rates.
    summary: WordsSummary,
    bands: Vec<BandCoverage>,
    /// Lemmas the user has met that are rarer than the shipped list reaches
    /// (or are proper nouns / typos). Not a band — they have no denominator.
    off_list: BandCoverage,
    /// Semantic domains (WordNet supersenses), commonest first. Empty for a
    /// language with no shipped map.
    supersenses: Vec<DomainCoverage>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DomainCoverage {
    /// WordNet's lexicographer file, e.g. `noun.food`.
    domain: String,
    /// Display form with the POS prefix stripped, e.g. `Food`.
    label: String,
    known: u32,
    word_box: u32,
    new: u32,
}

/// `GET /v2/words/{lang}/distribution` — Nation-style lexical coverage.
///
/// Deliberately NOT folded into `/v2/words/{lang}/report`: that is a hot path
/// hit on every gloss decision, and this would force the frequency table into
/// each of those calls for data no glosser needs.
///
/// Answers `501` for a language with no shipped frequency list, which the UI
/// renders as "not available for this language" rather than an error.
pub async fn get_words_distribution(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
    Query(q): Query<DistributionQuery>,
) -> ApiResult<Json<DistributionResponse>> {
    let lang = base_lang(&lang);
    // Both 501s BEFORE any work: a language with no analyzer or no frequency
    // list can never produce a response, so it must not fold anything first.
    if state.analyzers.get(&lang).is_none() {
        return Err(ApiError::not_implemented("no analyzer for this language"));
    }
    if crate::frequency::bands_for(
        &lang,
        state.analyzers.get(&lang).unwrap().as_ref(),
    )
    .is_none()
    {
        return Err(ApiError::not_implemented(
            "no frequency list for this language",
        ));
    }

    let cutoffs = gain_cutoffs(&q, now_ms())?;
    // The fold FIRST — it is already single-flighted and usually a memory hit,
    // and its identity is what stamps the cached response below.
    let projections = projections(&state, &user, &lang).await?;
    let version = (projections.folded_through_seq, projections.folded_rows);
    let key = format!(
        "{}:knowledge:{}",
        distribution_key(&user, &lang, &cutoffs),
        projections.knowledge_revision
    );

    if let Some(hit) = state.distribution_cache.get(&key, version) {
        return Ok(Json((*hit).clone()));
    }
    // SINGLE-FLIGHT, the half `deck_cache` never covered. The Words tab issues
    // this request twice concurrently (`<React.StrictMode>` mounts
    // `CoverageBands` twice), and both used to run the full-log fetch —
    // 41,333 events each, competing for the link and the 5-connection pool.
    let build_lock = state.distribution_cache.builder_lock(&key);
    let _building = build_lock.lock().await;
    if let Some(hit) = state.distribution_cache.get(&key, version) {
        return Ok(Json((*hit).clone()));
    }

    let built = build_distribution(&state, &lang, &cutoffs, &projections)?;
    Ok(Json(
        (*state.distribution_cache.put(key, version, built)).clone(),
    ))
}

/// The cache key's `(user, lang)` prefix — every cutoff set for one user's
/// language sorts under it. Split out so `AppState::distribution_builds` can
/// count the family without knowing how cutoffs are encoded.
///
/// `\u{1f}` (unit separator) as the delimiter: it cannot occur in a Supabase
/// user id or a language subtag, so no pair of distinct inputs can collide on
/// one key — which for a per-user cache would be a data leak, not a bug.
pub(crate) fn distribution_key_prefix(user: &str, lang: &str) -> String {
    format!("{user}\u{1f}{lang}\u{1f}")
}

fn distribution_key(user: &str, lang: &str, cutoffs: &[i64]) -> String {
    let joined = cutoffs
        .iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(",");
    format!("{}{joined}", distribution_key_prefix(user, lang))
}

#[cfg(test)]
mod distribution_key_tests {
    use super::*;

    /// Every input that changes the answer must change the key. A collision
    /// here is not a stale number — it is one user's vocabulary served to
    /// another, or a 90-day gain row labelled 7-day.
    #[test]
    fn the_key_separates_users_languages_and_cutoffs() {
        let base = distribution_key("u", "es", &[1, 2]);
        assert_ne!(base, distribution_key("v", "es", &[1, 2]), "user");
        assert_ne!(base, distribution_key("u", "ja", &[1, 2]), "language");
        assert_ne!(base, distribution_key("u", "es", &[1, 3]), "cutoffs");
        assert_ne!(base, distribution_key("u", "es", &[1]), "cutoff count");
        assert_eq!(
            base,
            distribution_key("u", "es", &[1, 2]),
            "same question, same key"
        );
    }

    /// The separator must not be forgeable out of the fields themselves —
    /// otherwise a crafted user id could address another user's entry.
    #[test]
    fn fields_cannot_run_together_into_another_keys_bytes() {
        assert_ne!(
            distribution_key("a\u{1f}es", "x", &[1]),
            distribution_key("a", "es", &[1])
        );
    }
}

/// The instants to measure gains from: the client's own local midnights, or
/// rolling multiples when it names none.
fn gain_cutoffs(q: &DistributionQuery, now: i64) -> Result<Vec<i64>, ApiError> {
    match q.gains_from.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            let mut parsed: Vec<i64> = Vec::new();
            for part in raw.split(',') {
                let Ok(at) = part.trim().parse::<i64>() else {
                    return Err(ApiError::bad_request(format!(
                        "bad gainsFrom instant: {part}"
                    )));
                };
                // A future cutoff would report every word as "gained".
                parsed.push(at.min(now));
            }
            parsed.truncate(MAX_GAIN_WINDOWS);
            Ok(parsed)
        }
        // No timezone to work from: rolling multiples, the honest default.
        // These move every millisecond, so a caller relying on them (curl, an
        // older client) never hits the response cache. Real clients send
        // `gainsFrom` — stable local midnights — and do.
        _ => Ok(GAIN_WINDOWS_DAYS
            .iter()
            .map(|&d| now - d * 86_400_000)
            .collect()),
    }
}

/// Build the distribution response. Called only on a cache miss.
///
/// Not `async` any more, and that is the headline: this function used to fetch
/// the user's entire event log. Everything it needs now is the shared fold it
/// is handed, plus two static tables (frequency bands, supersenses).
fn build_distribution(
    state: &Arc<AppState>,
    lang: &str,
    cutoffs: &[i64],
    projections: &Arc<crate::deck_cache::Projections>,
) -> Result<DistributionResponse, ApiError> {
    let lang = lang.to_string();
    let analyzer = state
        .analyzers
        .get(&lang)
        .ok_or_else(|| ApiError::not_implemented("no analyzer"))?;
    let bands = crate::frequency::bands_for(&lang, analyzer.as_ref())
        .ok_or_else(|| {
            ApiError::not_implemented("no frequency list for this language")
        })?;

    // ONE read of the shared fold answers the chart, the summary AND every
    // gains window (SV-26).
    //
    // `bucket_standings` joins the two roads into Known — explicit vocab
    // evidence (`marked_known`, a mature Anki seed) and FSRS maturity — and
    // carries WHEN each lemma entered the bucket it is in. That last part is
    // what retired this endpoint's full-log fetch: "gained since T" used to
    // mean replaying the whole history at T, once per window, because current
    // state cannot answer a question about the past. An entry instant can.
    //
    // "Known" via maturity is Anki's line: every presentable sense at a
    // stability of at least 21 days (`MATURE_STABILITY_DAYS`), which under
    // FSRS-4.5 at 0.9 retention is exactly Anki's `interval >= 21d` — so an
    // imported Anki card counts as known at the same threshold a word earned
    // here does. Not retrievability: that is momentary (true right after any
    // exposure, false a day later) and answers the backlog's question, not
    // this chart's. The event log is untouched; this is a read-time projection
    // like every other Level-2 number.
    let standings =
        review::bucket_standings(&projections.deck, &projections.aggs);

    // ── Headline summary + the per-window gains row ──────────────────────
    //
    // A comparison per lemma per window, over data already in memory. Each
    // window counts ENTRIES, not membership: a word that settled into the word
    // box 200 days ago is still there, and reporting it as this week's
    // progress congratulates the user for standing still.
    let gains = cutoffs
        .iter()
        .map(|&from_ms| {
            let mut gain = WindowGain {
                from_ms,
                known: 0,
                word_box: 0,
                new: 0,
            };
            for standing in
                standings.values().filter(|s| s.entered_since(from_ms))
            {
                match standing.bucket {
                    Bucket::Known => gain.known += 1,
                    Bucket::WordBox => gain.word_box += 1,
                    Bucket::New => gain.new += 1,
                }
            }
            gain
        })
        .collect();

    let mut summary = WordsSummary {
        known: 0,
        word_box: 0,
        new: 0,
        tracked: standings.len() as u32,
        gains,
    };
    for standing in standings.values() {
        match standing.bucket {
            Bucket::Known => summary.known += 1,
            Bucket::WordBox => summary.word_box += 1,
            Bucket::New => summary.new += 1,
        }
    }

    let n = bands.band_count();
    let mut known = vec![0u32; n];
    let mut word_box = vec![0u32; n];
    let mut fresh = vec![0u32; n];
    let mut off = BandCoverage {
        band: 0,
        label: "off-list".into(),
        start_rank: 0,
        end_rank: 0,
        total: 0,
        known: 0,
        word_box: 0,
        new: 0,
        untracked: 0,
    };

    for (lemma, standing) in &standings {
        let slot = bands.band_of(lemma).map(|band| (band - 1) as usize);
        let (k, w, f) = match slot {
            Some(i) => (&mut known[i], &mut word_box[i], &mut fresh[i]),
            None => (&mut off.known, &mut off.word_box, &mut off.new),
        };
        match standing.bucket {
            Bucket::Known => *k += 1,
            Bucket::WordBox => *w += 1,
            Bucket::New => *f += 1,
        }
        if slot.is_none() {
            off.total += 1;
        }
    }

    let bands_out = (0..n)
        .map(|i| {
            let total = bands.band_sizes()[i];
            let seen = known[i] + word_box[i] + fresh[i];
            let start = (i * crate::frequency::BAND_SIZE) as u32;
            let end = ((i + 1) * crate::frequency::BAND_SIZE) as u32;
            BandCoverage {
                band: (i + 1) as u32,
                label: format!("{}–{}", start + 1, end),
                start_rank: start,
                end_rank: end,
                total,
                known: known[i],
                word_box: word_box[i],
                new: fresh[i],
                // Saturating: a lemma can be banded from an inflection the
                // user met but that the band list reached by another route,
                // so `seen` can momentarily exceed `total`.
                untracked: total.saturating_sub(seen),
            }
        })
        .collect();

    // Semantic domains over the SAME bucket map, so the two charts on the page
    // describe one vocabulary rather than two.
    let mut domains: std::collections::BTreeMap<&'static str, (u32, u32, u32)> =
        Default::default();
    if let Some(senses) = crate::supersense::supersenses_for(&lang) {
        for (lemma, standing) in &standings {
            let Some(domain) = senses.domain_of(lemma) else {
                continue;
            };
            let slot = domains.entry(domain).or_default();
            match standing.bucket {
                Bucket::Known => slot.0 += 1,
                Bucket::WordBox => slot.1 += 1,
                Bucket::New => slot.2 += 1,
            }
        }
    }
    let mut supersenses: Vec<DomainCoverage> = domains
        .into_iter()
        .map(|(domain, (known, word_box, new))| DomainCoverage {
            label: crate::supersense::pretty(domain),
            domain: domain.to_string(),
            known,
            word_box,
            new,
        })
        .collect();
    // Commonest first; ties on the domain name so the order is reproducible.
    supersenses.sort_by(|a, b| {
        (b.known + b.word_box + b.new)
            .cmp(&(a.known + a.word_box + a.new))
            .then_with(|| a.domain.cmp(&b.domain))
    });

    Ok(DistributionResponse {
        summary,
        bands: bands_out,
        off_list: off,
        supersenses,
    })
}

#[derive(Deserialize)]
pub struct MarkKnownBody {
    lang: String,
    lemma: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeardTextBody {
    /// One immutable listen. Omitted by clients without a durable outbox.
    event_id: Option<String>,
    lang: String,
    /// The subtitle line text — the cloud tokenizes it (the client on web /
    /// phone has no analyzer). For a LOCAL episode the daemon does this from
    /// its sidecar; this is the same thing for a Drive-sourced episode.
    text: String,
    source: Option<String>,
    occurred_at_ms: Option<i64>,
    /// Context applied to EVERY token in `text`. Absent = `bare`, which is
    /// what playback exposure has always meant and what old clients send.
    ///
    /// The reviewer uses `line_incidental` here: playing an example line is
    /// real exposure for the words in it, but shallow — attention was on the
    /// card's word, not on them.
    encounter_context: Option<savi_core::encounter::EncounterContext>,
    /// One token to treat differently, matched case-insensitively against the
    /// analyzer's surface. The reviewer names the card's own word, so the line
    /// it appeared in does not record it as incidental — it was the point.
    focus_surface: Option<String>,
    /// Context for `focus_surface`. Ignored without it.
    focus_context: Option<savi_core::encounter::EncounterContext>,
    /// Record ONLY the tokens with these surfaces (case-insensitive); absent
    /// = every reportable token, as always.
    ///
    /// For a line that must be credited in parts — scene practice splits the
    /// learner's own sentence into words recalled and words copied off the
    /// screen, and each part has its own source. Posting each part as its own
    /// text used to mean the analyzer read `昨日 、 学校 へ 行っ た 。`, a
    /// string nobody said; sending the whole sentence with a filter keeps it
    /// analyzing what was actually said.
    #[serde(default)]
    only_surfaces: Option<Vec<String>>,
}

/// Base language subtag ("ja-CC" → "ja"), matching the daemon's normalize.
pub(crate) fn base_lang(lang: &str) -> String {
    lang.split(['-', '_'])
        .next()
        .unwrap_or(lang)
        .trim()
        .to_lowercase()
}

/// Persisted Android outboxes require an acknowledgement. An older server
/// cannot silently accept these writes as fresh listens on every retry.
pub async fn post_heard_once(
    state: State<Arc<AppState>>,
    user: AuthUser,
    body: Json<HeardTextBody>,
) -> ApiResult<Json<serde_json::Value>> {
    if body.event_id.is_none() {
        return Err(ApiError::bad_request("eventId is required"));
    }
    post_heard(state, user, body).await
}

// Stable on every server. The primary key spans all accounts. Tuple encoding
// keeps the fields separate even when an account or event ID contains ':'.
fn heard_token_id(user: &str, event: &str, index: usize) -> String {
    let key = serde_json::to_vec(&("savi.heard.v1", user, event, index))
        .expect("strings and token indexes are JSON serializable");
    let id = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, &key);
    format!("{HEARD_KEY_PREFIX}{id}")
}

/// `POST /v2/events/heard` — playback exposure for a Drive-sourced episode
/// (web / phone, no daemon). Tokenizes the line with the SAME savi-core
/// analyzer the daemon runs and ingests one Level-1 `TokenEncounter` per
/// reportable token, so passive listening still feeds the word report. A
/// language without an analyzer records nothing (returns 0). With an event ID,
/// retries reuse the same token keys. Without one each play is distinct.
pub async fn post_heard(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<HeardTextBody>,
) -> ApiResult<Json<serde_json::Value>> {
    if let Some(id) = body.event_id.as_deref() {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
        {
            return Err(ApiError::bad_request(
                "eventId must be 1-128 ASCII letters, digits, or -_.:",
            ));
        }
        let occurred = body.occurred_at_ms.ok_or_else(|| {
            ApiError::bad_request("occurredAtMs is required with eventId")
        })?;
        if occurred > now_ms().saturating_add(300_000) {
            return Err(ApiError::bad_request(
                "occurredAtMs is more than five minutes in the future",
            ));
        }
    }
    let lang = base_lang(&body.lang);
    let default_ctx = body.encounter_context.unwrap_or_default();
    let focus = body.focus_surface.as_deref().map(str::to_lowercase);
    let only: Option<std::collections::HashSet<String>> = body
        .only_surfaces
        .as_ref()
        .map(|list| list.iter().map(|s| s.to_lowercase()).collect());
    let mut encounters = Vec::new();
    if let Some(analyzer) = state.analyzers.get(&lang) {
        // Count positions before filtering. Equal words in a single line
        // are distinct exposures, and a partial retry must fill only gaps.
        let tokens = analyzer.reportable_lemmas(&body.text);
        for (index, token) in tokens.into_iter().enumerate() {
            if only
                .as_ref()
                .is_some_and(|o| !o.contains(&token.surface.to_lowercase()))
            {
                continue;
            }
            let mut e =
                TokenEncounter::new(&lang, &token.surface, body.source.clone());
            if let Some(id) = body.event_id.as_deref() {
                e.id = heard_token_id(&user, id, index);
            }
            e.reading = token.reading;
            e.pos = Some(token.pos);
            e.encounter_context = match (&focus, body.focus_context) {
                (Some(f), Some(ctx)) if *f == token.surface.to_lowercase() => {
                    ctx
                }
                _ => default_ctx,
            };
            if let Some(ms) = body.occurred_at_ms {
                e.occurred_at_ms = ms;
            }
            encounters.push(e);
        }
    }
    let lemmas = encounters.len();
    ingest(
        &state,
        &user,
        EventBatch {
            encounters,
            ..Default::default()
        },
    )
    .await?;
    // This counts analyzed tokens, even when ingest stored zero new rows.
    Ok(Json(match body.event_id {
        Some(id) => serde_json::json!({ "lemmas": lemmas, "eventId": id }),
        None => serde_json::json!({ "lemmas": lemmas }),
    }))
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
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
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
    if serde_json::to_vec(&body.value)
        .map(|v| v.len())
        .unwrap_or(usize::MAX)
        > MAX_VALUE_BYTES
    {
        return Err(ApiError::bad_request(
            "setting value too large (16 KiB max)",
        ));
    }
    let row = state
        .store
        .put_setting(&user, &key, body.value, body.updated_at_ms)
        .await?;
    if key == "saviRecordedHistoryComplete" {
        state.reading_evidence_cache.invalidate_user(&user);
    }
    Ok(Json(row))
}

/// The client sends the SHA-256 (lowercase hex) of the episode's durable
/// identity, never the identity itself: an `ingest:<library path>` key holds
/// `/` (which Firebase decodes from `%2F` before forwarding, splitting the
/// segment), can exceed any sane length, and names the show and episode in
/// every request log. A fixed-shape hash has none of those problems.
fn valid_episode_key(key: &str) -> bool {
    key.len() == 64
        && key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `GET /v2/playback-positions/{episodeKey}` — where this user left the
/// episode: the row, or `null` when nothing is stored. Deliberately not a 404:
/// a client must be able to tell "no position" from "no such route".
pub async fn get_playback_position(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(episode_key): Path<String>,
) -> ApiResult<Json<Option<PlaybackPositionRow>>> {
    if !valid_episode_key(&episode_key) {
        return Err(ApiError::bad_request(
            "invalid episode key (expected sha-256 hex)",
        ));
    }
    Ok(Json(
        state.store.playback_position(&user, &episode_key).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutPlaybackPositionBody {
    position_ms: i64,
    #[serde(default)]
    duration_ms: Option<i64>,
    updated_at_ms: i64,
}

/// `PUT /v2/playback-positions/{episodeKey}` — last-write-wins upsert of a
/// resume point. Always answers with the winning row.
///
/// The LWW clock is the client's, but never trusted past the server's: a
/// device whose clock reads 2100 would otherwise pin the row forever (there
/// is no delete). Clamping to "now" keeps a fast clock from winning more than
/// it has earned; a slow one still loses to writes within its skew, which is
/// the honest cost of client clocks.
pub async fn put_playback_position(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(episode_key): Path<String>,
    Json(body): Json<PutPlaybackPositionBody>,
) -> ApiResult<Json<PlaybackPositionRow>> {
    if !valid_episode_key(&episode_key) {
        return Err(ApiError::bad_request(
            "invalid episode key (expected sha-256 hex)",
        ));
    }
    if body.position_ms < 0
        || body.duration_ms.is_some_and(|d| d < 0)
        || body.updated_at_ms < 0
    {
        return Err(ApiError::bad_request(
            "positions and timestamps must be non-negative",
        ));
    }
    let row = PlaybackPositionRow {
        position_ms: body.position_ms,
        duration_ms: body.duration_ms,
        updated_at_ms: body.updated_at_ms.min(now_ms()),
    };
    let row = state
        .store
        .put_playback_position(&user, &episode_key, row)
        .await?;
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
    ingest(
        &state,
        &user,
        EventBatch {
            actions: vec![action],
            ..Default::default()
        },
    )
    .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ── SV-20: the Anki-style word reviewer ─────────────────────────────────────

/// The replay + filter shared by the three review endpoints: fold this user's
/// streams into the modified-FSRS deck (docs/learning/review-algorithm.md) and
/// build the lemma-exclusion predicate using the Spanish proper-noun heuristic.
/// The analyzer's reportable-lemma filter already drops grammar words.
/// SV-45 scoring inputs, derived from the projections the caller already holds.
///
/// The reviewer ranks by expected comprehension gained, which needs two things
/// the FSRS deck alone does not carry: what each word is WORTH to this learner,
/// and how much passive exposure it gets anyway. Both come from the vocabulary
/// aggregates that `projections` already folds beside the deck, so this costs
/// one pass and no extra query.
pub(crate) fn word_values(
    lang: &str,
    aggs: &std::collections::HashMap<String, savi_core::vocab::LemmaAgg>,
) -> savi_core::wordvalue::WordValue {
    savi_core::wordvalue::WordValue::from_aggregates(
        lang,
        aggs,
        savi_core::wordvalue::DEFAULT_PRIOR_STRENGTH,
    )
}

/// The learner's token rate — total exposures over the distinct days they have
/// any. Turns a per-word occurrence RATE into an expected COUNT over the
/// objective's horizon.
///
/// Averaged over days with activity rather than calendar days since signup: a
/// fortnight away should not read as a permanent collapse in how much the
/// learner watches, because the counterfactual it feeds ("will this word come
/// back on its own?") is about their habit, not their last two weeks.
pub(crate) fn tokens_per_day(
    aggs: &std::collections::HashMap<String, savi_core::vocab::LemmaAgg>,
) -> f64 {
    let total: u64 = aggs.values().map(|a| a.exposures).sum();
    let days: std::collections::HashSet<i64> = aggs
        .values()
        .flat_map(|a| a.exposure_days.iter().copied())
        .collect();
    (total as f64 / days.len().max(1) as f64).max(1.0)
}

pub(crate) async fn review_deck(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<Arc<crate::deck_cache::Projections>, ApiError> {
    projections(state, user, lang).await
}

/// This user+language's Level-2 projections, folded once and shared (SV-26).
///
/// Every caller used to fetch the whole history and replay it independently,
/// so opening Review then Stats folded the log four or five times — and
/// `POST /v2/gloss` would have folded it once per subtitle line. Now the fold
/// happens on a miss and is reused until an ingest invalidates it (or the
/// TTL lapses; see `deck_cache`).
///
/// Both projections are built together from ONE `streams()` fetch because the
/// callers need both and they read the same three streams.
pub(crate) async fn projections(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<Arc<crate::deck_cache::Projections>, ApiError> {
    let now = now_ms();
    if let Some(cached) = state.deck_cache.get(user, lang, now) {
        // Memory hits are SILENT, and deliberately so: `POST /v2/gloss` calls
        // this once per subtitle line, so logging them would bury everything
        // else. Silence here means the cache is doing its job — any line below
        // means a read paid for something.
        return crate::review_pipeline::projection::overlay(
            state, user, lang, cached,
        )
        .await;
    }
    // DETACHED, and that is the whole point. Everything below used to run
    // inline in the request future, so a client that gave up — the extension
    // aborts a gloss fetch at 8s — dropped the handler mid-fold and
    // `deck_cache.put` never ran. The next line restarted the same ~20s fold
    // and died the same way, so a cold cache could never be warmed and glossing
    // stayed broken until the process was restarted. `tokio::spawn` decouples
    // the WORK from the WAITER: dropping a JoinHandle detaches its task rather
    // than aborting it, so an abandoned request still leaves a published fold
    // for the next one. Same reasoning as the `persist` spawn at the bottom of
    // the fold.
    //
    // The trade this spends: a disconnecting client can no longer shed the
    // work behind its own request, since the spawned task keeps running
    // regardless of whether anyone is still waiting on it. Deliberate at this
    // scale (single-flight per key, two users) — flagged here so a heavier
    // fold added behind this seam later doesn't inherit it by accident.
    let (bg_state, bg_user, bg_lang) =
        (state.clone(), user.to_string(), lang.to_string());
    let base = tokio::spawn(async move {
        build_projections(&bg_state, &bg_user, &bg_lang).await
    })
    .await
    .map_err(|e| {
        ApiError::internal(format!("projection fold panicked: {e}"))
    })??;
    crate::review_pipeline::projection::overlay(state, user, lang, base).await
}

/// The expensive half of [`projections`], run on its own task so no caller's
/// lifetime can cancel it. Single-flighted: whoever arrives second waits on the
/// build lock and then finds the winner's fold already published.
async fn build_projections(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<Arc<crate::deck_cache::Projections>, ApiError> {
    // SINGLE-FLIGHT. The Words tab fires several requests at once and each one
    // missed the cache independently — two concurrent 209-second folds of the
    // same 41,608 events, then two persists corrupting each other. Whoever
    // arrives second waits here and, below, finds the winner's fold already
    // published.
    let build_lock = state.deck_cache.builder_lock(user, lang);
    let _building = build_lock.lock().await;

    // Double-check: the wait may have been exactly long enough for the winner
    // to publish, in which case there is nothing left to do.
    let now = now_ms();
    if let Some(cached) = state.deck_cache.get(user, lang, now) {
        return Ok(cached);
    }

    // How a read was served, and what it cost. Answers "why did the Words tab
    // take 15 seconds?" by looking instead of guessing — the same reason the
    // gloss path explains itself. One line per non-memory read, so a normal
    // browsing session is quiet.
    //
    // TWO clocks, and the difference matters. `started` is the whole read;
    // `stage` is reset after each stage that logs, so every line reports the
    // work that line is about. Sharing one clock is how the restore's cost got
    // attributed to the delta: on a cold instance the restore takes ~10-12s and
    // the delta that follows it takes 1.5-1.8s, but both printed
    // `started.elapsed()`, so the delta line read "11.9s". That gap was then
    // blamed on the analyzer's 497k-line lemmatization table being built on
    // first use — which `cargo run --release -p savi-core --example
    // table_build` measures at ~96ms, two orders of magnitude out. A
    // misattributed measurement is worse than no measurement: it is a
    // confident wrong answer, and it queued a build-time precompute that would
    // have bought a tenth of a second.
    let started = std::time::Instant::now();
    let mut stage = started;
    let mut rebuild_reason = "no_valid_snapshot";

    // Cold start: memory is empty (a Cloud Run start, deploy, or scale-to-zero)
    // but the fold may be on disk. Restoring it turns a full history replay
    // into a row read — and it lands in the SAME cache slot, so the delta path
    // below then brings it up to date exactly as if it had been folded here.
    //
    // A restore failure is never fatal: this is a cache, so we fall through to
    // folding from the log, which is always correct.
    if state.deck_cache.get_stale(user, lang).is_none() {
        let restored = state
            .store
            .lemma_state_load(
                user,
                lang,
                crate::lemma_state::PROJECTION_VERSION,
            )
            .await;
        if restored.is_err() {
            rebuild_reason = "restore_failed";
        }
        if let Ok(Some(saved)) = restored {
            let restored = saved.rows.len();
            let (deck, aggs) = crate::lemma_state::assemble(saved.rows);
            savi_info!(
                "savi: projections {lang} — restored {restored} lemmas from \
                     lemma_state ({:?})",
                stage.elapsed()
            );
            stage = std::time::Instant::now();
            state.deck_cache.put(
                user,
                lang,
                deck,
                aggs,
                saved.folded_through_seq,
                saved.folded_rows,
                saved.max_occurred_at_ms,
                now,
            );
            state.deck_cache.mark_dirty(user, lang);
        }
    }

    // Delta path: bring the existing fold up to date instead of replaying the
    // whole history. Two guards decide whether that is SAFE, and either one
    // failing falls through to a full re-fold rather than serving a deck that
    // disagrees with the log.
    if let Some(stale) = state.deck_cache.get_stale(user, lang) {
        // Ask the cheap question first: has anything changed AT ALL?
        //
        // This is the warm read, and it is by far the commonest one — the TTL
        // lapses far more often than the log moves. Answering it used to mean
        // calling `streams_since`, which fetches every new event and runs a
        // three-table `COUNT(*)`: five sequential round trips (a `DEALLOCATE
        // ALL`, three selects, a count) to establish that nothing had happened.
        // On a 299ms-RTT link that measured ~1.9s of pure latency moving zero
        // rows, on every Words tab load past the 60-second TTL.
        //
        // A probe failure is NEVER fatal — fall through to the delta path,
        // which is always correct, just slower.
        if let Ok((max_seq, total_rows)) =
            state.store.event_watermark(user, lang).await
        {
            // `total_rows` is the load-bearing half: the log is append-only, so
            // an unchanged count means nothing was added. `max_seq` is checked
            // too because it is free here, and `None` (no events in this
            // language at all) must not be compared against a watermark that
            // was never set.
            let seq_unchanged = match max_seq {
                Some(seq) => seq == stale.folded_through_seq,
                None => true,
            };
            if total_rows == stale.folded_rows && seq_unchanged {
                savi_info!(
                    "savi: projections {lang} — unchanged at {total_rows} \
                     events \
                     ({:?}, {:?} total)",
                    stage.elapsed(),
                    started.elapsed()
                );
                return Ok(state.deck_cache.put(
                    user,
                    lang,
                    stale.deck.clone(),
                    stale.aggs.clone(),
                    stale.folded_through_seq,
                    stale.folded_rows,
                    stale.max_occurred_at_ms,
                    now,
                ));
            }
        }

        let delta = state
            .store
            .streams_since(user, lang, stale.folded_through_seq)
            .await?;
        let (encs, acts, revs) = &delta.streams;
        let new_rows = (encs.len() + acts.len() + revs.len()) as i64;

        // Guard 1 — completeness. `seq` is assigned at INSERT time, so a
        // lower-seq transaction can commit after a higher one and never appear
        // above the watermark again. Counting rows catches that (and any other
        // skip) regardless of cause.
        let complete = stale.folded_rows + new_rows == delta.total_rows;

        // Guard 2 — ordering. `Deck::fold_more` is a replay and FSRS is
        // path-dependent, so a backdated event must be re-played in its true
        // position. An Anki seed import or an offline device catching up
        // produces exactly that.
        //
        // ACTIONS are checked too, since SV-26's bucket-entry instants. The
        // vocab accumulators used to be pure max/min/count/set — order-free by
        // construction, which is why actions were exempt — but
        // `bucket_since_ms` records a TRANSITION, and a backdated
        // `marked_known` replayed last would date the word's arrival in Known
        // to the wrong instant and misreport every gains window after it.
        let in_order = encs
            .iter()
            .all(|e| e.occurred_at_ms >= stale.max_occurred_at_ms)
            && revs
                .iter()
                .all(|r| r.occurred_at_ms >= stale.max_occurred_at_ms)
            && acts
                .iter()
                .all(|a| a.occurred_at_ms >= stale.max_occurred_at_ms);

        if !complete {
            rebuild_reason = "event_count_mismatch";
        } else if !in_order {
            rebuild_reason = "out_of_order_event";
        }
        if complete && in_order {
            if new_rows == 0 {
                savi_info!(
                    "savi: projections {lang} — delta: no new events ({:?}, \
                         {:?} total)",
                    stage.elapsed(),
                    started.elapsed()
                );
                // Nothing new — just re-stamp so the TTL recheck backs off.
                return Ok(state.deck_cache.put(
                    user,
                    lang,
                    stale.deck.clone(),
                    stale.aggs.clone(),
                    stale.folded_through_seq,
                    stale.folded_rows,
                    stale.max_occurred_at_ms,
                    now,
                ));
            }
            let mut deck = stale.deck.clone();
            let mut aggs = stale.aggs.clone();
            let max_at =
                latest_instant(encs, acts, revs).max(stale.max_occurred_at_ms);
            match state.analyzers.get(lang) {
                Some(analyzer) => {
                    let lemmatize = |e: &TokenEncounter| {
                        analyzer
                            .reportable_lemmas(&e.surface)
                            .into_iter()
                            .next()
                            .map(|t| t.lemma)
                    };
                    deck.fold_more(
                        lang,
                        encs,
                        revs,
                        review::DepthWeights::default(),
                        &lemmatize,
                    );
                    savi_core::vocab::aggregate_into(
                        &mut aggs, lang, encs, acts, &lemmatize,
                    );
                }
                None => {
                    deck.fold_more(
                        lang,
                        encs,
                        revs,
                        review::DepthWeights::default(),
                        |_| None,
                    );
                    savi_core::vocab::aggregate_into(
                        &mut aggs,
                        lang,
                        encs,
                        acts,
                        |_| None,
                    );
                }
            }
            savi_info!(
                "savi: projections {lang} — delta: {new_rows} new events \
                 ({:?}, \
                     {:?} total)",
                stage.elapsed(),
                started.elapsed()
            );
            let projections = state.deck_cache.put(
                user,
                lang,
                deck,
                aggs,
                delta.max_seq,
                delta.total_rows,
                max_at,
                now,
            );
            // A delta THIS large means the durable cursor is far behind — and
            // left alone it stays behind: this branch succeeding is exactly
            // what keeps the full fold (and with it the persist) from ever
            // running again. Measured in production (SV-49): one cursor stuck
            // at 500 folded rows re-fetched a 40,271-row "delta" (~8 MB) on
            // every cold start, ~10×/day, indefinitely. Persisting here is a
            // write — free on the egress meter — and caps what any future
            // cold start can be asked to re-fetch at the threshold.
            if new_rows >= PERSIST_DELTA_ROWS {
                let (bg_state, bg_user, bg_lang, bg_proj) = (
                    state.clone(),
                    user.to_string(),
                    lang.to_string(),
                    projections.clone(),
                );
                tokio::spawn(async move {
                    persist(&bg_state, &bg_user, &bg_lang, &bg_proj).await;
                });
            }
            return Ok(projections);
        }
    }

    // Full fold: no cached deck, or a guard rejected the delta.
    state.deck_cache.note_full_fold(user, lang);
    // ONE fetch. `streams_since(i64::MIN)` IS the whole history, and it also
    // returns the watermark and row count — which an earlier version refetched
    // the entire log a second time to obtain, doubling the slowest thing a cold
    // read does and hanging the Words tab on a large log.
    let all = state.store.streams_since(user, lang, i64::MIN).await?;
    let (encs, acts, revs) = &all.streams;
    let deck = deck_over(state, lang, encs, revs);
    let mut aggs = HashMap::new();
    match state.analyzers.get(lang) {
        Some(analyzer) => {
            savi_core::vocab::aggregate_into(&mut aggs, lang, encs, acts, |e| {
                analyzer
                    .reportable_lemmas(&e.surface)
                    .into_iter()
                    .next()
                    .map(|t| t.lemma)
            })
        }
        None => savi_core::vocab::aggregate_into(
            &mut aggs,
            lang,
            encs,
            acts,
            |_| None,
        ),
    }
    // The store's own count, not the fetched lengths — it is what the delta
    // path's completeness guard compares against, so they must agree.
    let rows = all.total_rows;
    let max_at = latest_instant(encs, acts, revs);
    savi_notice!(
        "savi: projections {lang} — FULL FOLD of {rows} events ({:?}) — \
         reason={rebuild_reason}",
        started.elapsed()
    );
    let projections = state.deck_cache.put(
        user,
        lang,
        deck,
        aggs,
        all.max_seq,
        rows,
        max_at,
        now,
    );
    // Written in the BACKGROUND, never in the request path. Persisting a real
    // deck is tens of thousands of rows across five tables, and awaiting that
    // made every cold read wait for the whole write to Supabase before
    // answering — the Words tab hung for minutes.
    //
    // Fire-and-forget is safe precisely because this is a cache: the reader
    // already has its answer from memory, and if the write is lost the next
    // cold start just folds from the log again.
    let (bg_state, bg_user, bg_lang, bg_proj) = (
        state.clone(),
        user.to_string(),
        lang.to_string(),
        projections.clone(),
    );
    tokio::spawn(async move {
        persist(&bg_state, &bg_user, &bg_lang, &bg_proj).await;
    });
    Ok(projections)
}

/// A delta of at least this many events re-persists the fold (SV-49).
///
/// Small deltas deliberately don't: during watching (a drain every ~30 s) a
/// per-delta persist would rewrite every `lemma_state` row a couple of times a
/// minute to move the cursor a few events. But "never on a delta" turned out
/// to be a trap — see the delta branch — so the threshold splits the two
/// regimes. It is also the ceiling on what a cold start re-fetches: the
/// restore's catch-up delta can lag at most this many events before the next
/// fold persists a fresh cursor. 2,000 encounter rows is ~400 kB on the wire,
/// noise beside the restore itself; the stuck cursor it replaces was 20× that
/// on every cold start.
///
/// `pub` so the integration tests exercise the real boundary instead of a
/// copied number.
pub const PERSIST_DELTA_ROWS: i64 = 2_000;

/// Write a fold to `lemma_state` so the next cold start reads rows instead of
/// replaying the log.
///
/// On a FULL fold, and on a delta of [`PERSIST_DELTA_ROWS`] or more — but not
/// on small deltas: those re-persist the whole projection for a handful of
/// changed lemmas, which during watching (a drain every ~30 s) would mean
/// rewriting every row a couple of times a minute. Cold starts are rare, and a
/// slightly-behind snapshot costs only the delta needed to catch it up — which
/// the restore path runs anyway.
///
/// Failure is logged, never propagated: this is a cache, and a read that
/// couldn't be saved is still a correct read.
async fn persist(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
    projections: &crate::deck_cache::Projections,
) {
    let saved = crate::store::PersistedProjection {
        rows: crate::lemma_state::slice(&projections.deck, &projections.aggs),
        folded_through_seq: projections.folded_through_seq,
        folded_rows: projections.folded_rows,
        max_occurred_at_ms: projections.max_occurred_at_ms,
    };
    let rows = saved.rows.len();
    let started = std::time::Instant::now();
    match state
        .store
        .lemma_state_save(
            user,
            lang,
            &saved,
            crate::lemma_state::PROJECTION_VERSION,
        )
        .await
    {
        // Logged on SUCCESS too, not just failure: this write is what turns
        // the next cold start into a row read instead of a full fold, and it
        // had never once landed — so "did it persist?" needs an answer that
        // isn't the absence of an error.
        Ok(crate::store::SnapshotSave::Saved) => savi_info!(
            "lemma_state saved {rows} lemmas for {lang} ({:?})",
            started.elapsed()
        ),
        Ok(crate::store::SnapshotSave::Superseded) => {
            savi_info!("lemma_state publication superseded for {lang}")
        }
        Err(e) => {
            savi_warn!(
                "lemma_state save failed for {lang} (cache only, read \
                 still served): {e}"
            )
        }
    }
}

/// The latest `occurred_at_ms` across all three streams, or `i64::MIN` when
/// they are empty — the delta path's ordering floor.
fn latest_instant(
    encs: &[TokenEncounter],
    acts: &[LearningAction],
    revs: &[review::ReviewEvent],
) -> i64 {
    encs.iter()
        .map(|e| e.occurred_at_ms)
        .chain(acts.iter().map(|a| a.occurred_at_ms))
        .chain(revs.iter().map(|r| r.occurred_at_ms))
        .max()
        .unwrap_or(i64::MIN)
}

/// The deck fold itself, over streams the caller already holds. Split out of
/// [`review_deck`] so a handler needing BOTH the deck and the vocab buckets
/// (`POST /v2/gloss`) pays for one `streams()` fetch instead of two.
pub(crate) fn deck_over(
    state: &Arc<AppState>,
    lang: &str,
    encs: &[TokenEncounter],
    revs: &[savi_core::review::ReviewEvent],
) -> review::Deck {
    match state.analyzers.get(lang) {
        Some(analyzer) => review::Deck::fold(
            lang,
            encs,
            revs,
            review::DepthWeights::default(),
            |e: &TokenEncounter| {
                analyzer
                    .reportable_lemmas(&e.surface)
                    .into_iter()
                    .next()
                    .map(|t| t.lemma)
            },
        ),
        None => review::Deck::fold(
            lang,
            encs,
            revs,
            review::DepthWeights::default(),
            |_| None,
        ),
    }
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
    /// Overview only: the instant "today" began, epoch ms, for the
    /// reviewed-today count.
    ///
    /// The CLIENT names it, because a local day is a calendar fact and this
    /// server performs no calendar arithmetic — the same contract `gainsFrom`
    /// and `/v2/stats/engagement` follow. A UTC day would roll over at 21:00
    /// for a UTC-3 learner and report an evening session as tomorrow's work.
    #[serde(default)]
    reviewed_since_ms: Option<i64>,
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
    /// Legacy score (SV-20), retained unchanged for wire compatibility.
    /// **No longer the ranking key** — see `comprehension_gain`.
    urgency: f64,
    /// SV-45: expected comprehension gained by reviewing this word now, and
    /// the key the session is ordered by. Additive, so a client that ignores
    /// it keeps parsing and simply gets a better-ordered session.
    comprehension_gain: f64,
    /// SV-23: drawn by the exploration slice rather than by urgency. The client
    /// echoes it back as the rating's `selection` so the log records how the
    /// card was chosen. Serialized always (not skipped when false) — a client
    /// must be able to tell "urgency" from "field absent, old server".
    exploration: bool,
    senses: Vec<SessionSenseDto>,
    /// Where the learner last met this word — the FORM they heard and the
    /// line it came from. Absent for a word with no encounter behind it
    /// (imported/known-marked words reach a card through `LearningAction`).
    ///
    /// The line text itself is deliberately NOT here. It lives in the episode
    /// sidecar, which the client already resolves for playback — from the
    /// daemon on desktop, from Drive on web. Serving it from the cloud would
    /// mean storing transcript snippets server-side, which is a sensitivity
    /// tier of its own (hard constraint #2) and would only ever cover
    /// encounters recorded after the change. A pointer costs nothing and works
    /// on the whole history.
    ///
    /// Kept as `contexts[0]` so a client built against the older contract goes
    /// on working unchanged; `contexts` is the additive replacement.
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<CardContextDto>,
    /// Every candidate the card could prompt with, already in rotation order
    /// — the client walks it by view, and never has to know about
    /// breadth-first ordering or the day seed.
    ///
    /// All of them rather than a page: at most 8 per card and 20 cards a
    /// session, which is ~16 KB before gzip and irrelevant beside the fold
    /// this response may sit behind. The bound that matters is how many the
    /// CLIENT resolves to text, since each new episode is a sidecar fetch.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    contexts: Vec<CardContextDto>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CardContextDto {
    /// The surface as captured: `mía` where the lemma is `mío`.
    surface: String,
    /// Opaque provenance string; `episode:<id>:line:<n>` is the resolvable
    /// shape. The client decides what it can resolve.
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    at_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSenseDto {
    sense_key: String,
    gloss: String,
    /// True when the label was AI-generated at session time because no stored
    /// label existed (bare-only history). Rating the card persists it.
    generated: bool,
    /// Legacy score, retained for compatibility. Not the ranking key.
    urgency: f64,
    /// SV-45: expected comprehension gained by reviewing this sense now.
    comprehension_gain: f64,
    retrievability: f64,
}

/// Every candidate this card can prompt with, in the order the client should
/// walk them across successive views.
///
/// `offset` selects the starting FORM: one choice per (card, day), stable if
/// the session is re-fetched, different tomorrow, and independent per card so
/// a session is not every-word-in-its-first-form. Ordering the whole list
/// server-side is what keeps the client from having to know about
/// breadth-first walks or the day seed — it just indexes by view.
///
/// The offset MUST come from an avalanching mix, not from `seed ^ hash` as the
/// first cut had it. `seed` embeds the day number, which increments by one, so
/// `(day ^ h) % n` is not random across days — it is a low-bit pattern. With 8
/// forms that is literally `low3(day) ^ low3(h)`, so a card reviewed on an
/// 8-day interval — an utterly ordinary FSRS interval — opens on the SAME form
/// every single time, forever, and the learner concludes the rotation does not
/// work. `mix64` decorrelates the day, so consecutive and regularly-spaced
/// days pick independently and every form gets an equal share of first views.
fn card_contexts(
    variants: &[review::EncounterRef],
    offset: u64,
) -> Vec<CardContextDto> {
    review::rotation_order(variants, offset)
        .into_iter()
        .map(|i| CardContextDto {
            surface: variants[i].surface.clone(),
            source: variants[i].source.clone(),
            at_ms: variants[i].at_ms,
        })
        .collect()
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
        Some(other) => {
            return Err(ApiError::bad_request(format!("unknown mode: {other}")))
        }
    };
    let projections = review_deck(&state, &user, &lang).await?;
    let deck = &projections.deck;
    let now = savi_core::event::now_ms();
    let throughput = deck.throughput_per_day(
        now,
        THROUGHPUT_WINDOW_DAYS,
        DEFAULT_THROUGHPUT,
    );
    // Session identity doubles as the vicinity-shuffle seed: same day + same
    // backlog → same session (deterministic), new day → fresh rotation.
    let seed = (now.div_euclid(86_400_000) as u64) ^ fxhash(&user);
    let values = word_values(&lang, &projections.aggs);
    let scoring =
        review::SessionScoring::new(&values, tokens_per_day(&projections.aggs));
    let cards = {
        let deck_ref = &deck;
        // The exploration slice (SV-23): 10% of the session is drawn uniformly
        // rather than by urgency, so the log contains a subsample that was NOT
        // selected by the scheduler's own beliefs. Without it every rating is
        // conditioned on the model being validated, and no amount of
        // accumulated data can check whether those beliefs are right.
        review::assemble_session(
            deck_ref,
            mode,
            size,
            now,
            throughput,
            seed,
            review::EXPLORATION_SHARE,
            &scoring,
            |lemma| {
                review::is_probable_proper_noun(deck_ref, lemma)
                    || (mode == review::Direction::Comprehension
                        && projections.aggs.get(lemma).is_some_and(|a| {
                            a.knowledge_bucket == Some(Bucket::Known)
                        }))
            },
        )
    };
    let (backlog_size, _) = review::urgency_histogram(
        &deck,
        mode,
        now,
        throughput,
        1,
        // `backlogSize` counts everything below the retention line; gating to
        // due cards here would make it count the session, not the backlog.
        &review::SessionScoring::new(
            &values,
            tokens_per_day(&projections.aggs),
        )
        .including_not_due(),
        |lemma| {
            review::is_probable_proper_noun(&deck, lemma)
                || (mode == review::Direction::Comprehension
                    && projections.aggs.get(lemma).is_some_and(|a| {
                        a.knowledge_bucket == Some(Bucket::Known)
                    }))
        },
    );

    // Fallback gloss generation for senseless (bare-only) words.
    let mut dtos = Vec::with_capacity(cards.len());
    for card in cards {
        let mut senses = Vec::with_capacity(card.senses.len());
        for s in card.senses {
            let (gloss, generated) = if s.gloss.trim().is_empty() {
                match generate_gloss(&state, &user, &lang, &card.lemma).await {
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
                comprehension_gain: s.comprehension_gain,
                retrievability: s.retrievability,
            });
        }
        if senses.is_empty() {
            continue; // a word whose only sense had no label and no generator
        }
        let variants = deck
            .encountered_as
            .get(&card.lemma)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let contexts =
            card_contexts(variants, mix64(seed ^ fxhash(&card.lemma)));
        dtos.push(SessionCardDto {
            lemma: card.lemma,
            direction: card.direction,
            urgency: card.urgency,
            comprehension_gain: card.comprehension_gain,
            exploration: card.exploration,
            senses,
            context: contexts.first().cloned(),
            contexts,
        });
    }

    Ok(Json(ReviewSessionResponse {
        cards: dtos,
        backlog_size,
        throughput_per_day: throughput,
        generated_at: now,
    }))
}

async fn generate_gloss(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
    lemma: &str,
) -> Option<String> {
    let ai = state.ai.clone()?;
    let user_ai = crate::ai::user_ai(state, user).await;
    let lang = lang.to_string();
    let lemma = lemma.to_string();
    tokio::task::spawn_blocking(move || {
        crate::ai::gloss_word(&ai, &user_ai, &lang, &lemma)
    })
    .await
    .ok()
    .flatten()
}

/// SplitMix64 finalizer — an avalanching integer mix.
///
/// Needed wherever a *sequential* input (a day number) has to behave like a
/// random one. XOR and modulo preserve low-bit structure, so `(day ^ k) % n`
/// is periodic in `day`; a card reviewed on a regular interval then keeps
/// drawing the same value. One pass of this decorrelates neighbouring and
/// evenly-spaced inputs, which is exactly the property the form rotation
/// depends on.
fn mix64(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

/// Cheap deterministic string hash for the per-user seed component.
fn fxhash(s: &str) -> u64 {
    s.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
        (h ^ b as u64).wrapping_mul(0x1000_0000_01b3)
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewOverviewResponse {
    backlog_size: usize,
    histogram: Vec<review::UrgencyBin>,
    throughput_per_day: f64,
    /// True when `throughputPerDay` is the cold-start CONSTANT rather than a
    /// measurement — i.e. there is no review history in the window.
    ///
    /// Without this the two are indistinguishable on the wire, and a client
    /// showing "N days to clear at your current pace" would state a
    /// fabrication with full confidence to someone who has never reviewed.
    throughput_is_default: bool,
    /// DISTINCT words graded since `reviewedSinceMs`. `None` when the client
    /// sent no instant — absent rather than 0, because "you reviewed nothing"
    /// and "you didn't say when today started" are different statements and
    /// only one of them is about the learner.
    #[serde(skip_serializing_if = "Option::is_none")]
    reviewed_since: Option<i64>,
    generated_at: i64,
}

/// DISTINCT words the learner worked on since `since_ms` — graded reviews and
/// scene production together (SV-10).
///
/// A scene is retrieval: reaching for `facturar` and saying it out loud is at
/// least what a flashcard asks for. Counting only `review_events` told someone
/// who had spent an afternoon in scenes that they had reviewed nothing, which
/// is both wrong and exactly the wrong thing to tell them.
///
/// Unioned before counting, so a word both drilled and used counts once. The
/// scene half arrives as SURFACES (Level-1 stores what was said) and is
/// lemmatized here with the same analyzer the fold uses — without that the two
/// halves would not be the same kind of thing, and `facturé` would count
/// separately from `facturar`.
async fn words_practised_since(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
    since: i64,
) -> anyhow::Result<i64> {
    let mut words: std::collections::HashSet<String> = state
        .store
        .reviewed_lemmas_since(user, lang, since)
        .await?
        .into_iter()
        .collect();
    let surfaces = state
        .store
        .scene_practice_surfaces_since(user, lang, since)
        .await?;
    match state.analyzers.get(lang) {
        Some(analyzer) => {
            for surface in &surfaces {
                if let Some(t) =
                    analyzer.reportable_lemmas(surface).into_iter().next()
                {
                    words.insert(t.lemma);
                }
            }
        }
        // No analyzer for this language: the surface IS the best lemma
        // available, which is the same fallback the fold makes.
        None => words.extend(surfaces),
    }
    Ok(words.len() as i64)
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
        Some(other) => {
            return Err(ApiError::bad_request(format!("unknown mode: {other}")))
        }
    };
    let projections = review_deck(&state, &user, &lang).await?;
    let deck = &projections.deck;
    let now = savi_core::event::now_ms();
    let measured =
        deck.measured_throughput_per_day(now, THROUGHPUT_WINDOW_DAYS);
    let throughput = measured.unwrap_or(DEFAULT_THROUGHPUT);
    let values = word_values(&lang, &projections.aggs);
    let scoring =
        review::SessionScoring::new(&values, tokens_per_day(&projections.aggs));
    // The histogram describes the whole backlog, so it must not apply the due
    // gate either — the not-yet-due mass is most of the curve.
    let scoring = scoring.including_not_due();
    let (backlog_size, histogram) = review::urgency_histogram(
        &deck,
        mode,
        now,
        throughput,
        OVERVIEW_BINS,
        &scoring,
        |lemma| {
            review::is_probable_proper_noun(&deck, lemma)
                || (mode == review::Direction::Comprehension
                    && projections.aggs.get(lemma).is_some_and(|a| {
                        a.knowledge_bucket == Some(Bucket::Known)
                    }))
        },
    );
    // Clamped to `now`: a future "today" would count nothing and read as "you
    // have done no work", which is a lie told by a clock skew.
    let reviewed_since = match q.reviewed_since_ms.map(|at| at.min(now)) {
        Some(since) => words_practised_since(&state, &user, &lang, since)
            .await
            .ok(),
        None => None,
    };
    Ok(Json(ReviewOverviewResponse {
        backlog_size,
        histogram,
        throughput_per_day: throughput,
        throughput_is_default: measured.is_none(),
        reviewed_since,
        generated_at: now,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordListQuery {
    /// Case- and accent-insensitive substring match on the lemma.
    #[serde(default)]
    q: Option<String>,
    /// Restrict to one bucket (`new` | `word_box` | `known`); absent = all.
    #[serde(default)]
    bucket: Option<String>,
    /// `urgent` (default) | `proficiency` | `recent` | `alpha` | `exposures`.
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    offset: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordListRow {
    lemma: String,
    bucket: Bucket,
    exposures: u64,
    exposure_days: u64,
    last_seen_ms: i64,
    /// Exposure-weighted mean retrievability across the lemma's comprehension
    /// senses, in [0, 1]. `0.0` for a lemma with no memory state at all.
    proficiency: f64,
    /// FSRS stability in days — how long the memory holds, and the quantity
    /// the 21-day Known line is compared against. From the GOVERNING sense
    /// (lowest stability), as are `difficulty` and `retrievability`, so the
    /// three describe one card rather than three different ones.
    stability: Option<f64>,
    /// FSRS difficulty, 1 (easy) – 10 (hard). Intrinsic to the item; unlike
    /// retrievability it does not decay with time.
    difficulty: Option<f64>,
    /// Probability of recalling the governing sense right now. Differs from
    /// `proficiency`, which is a mean over ALL senses — this one is the floor.
    retrievability: Option<f64>,
    /// `null` for a word the scheduler has no card for (no presentable sense),
    /// which is why the column is nullable rather than 0 — "not reviewable"
    /// and "not urgent" are different facts.
    urgency: Option<f64>,
    /// SV-45: expected comprehension gained by reviewing this word now — what
    /// `sort=urgent` actually orders by. `null` on the same rows `urgency` is.
    comprehension_gain: Option<f64>,
    /// When the weakest sense decays past the 0.9 retention line. Already past
    /// for a word in the backlog. `null` alongside a null `urgency`.
    due_at_ms: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordListResponse {
    words: Vec<WordListRow>,
    /// Rows matching the filters BEFORE paging — the list's "of N" and the
    /// signal that another page exists.
    total: usize,
    offset: usize,
    limit: usize,
    generated_at: i64,
}

/// Lowercase and strip combining accents so "voy" finds "vóy" and "ir" finds
/// "Ir". Deliberately not a full Unicode fold: the search box is a filter over
/// a list the user is already looking at, not a dictionary lookup.
fn search_key(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ä' | 'ã' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            other => other,
        })
        .collect()
}

/// `GET /v2/words/{lang}/list` — the browsable word list (SV-22): one row per
/// tracked lemma with its bucket, exposure history, proficiency and review
/// standing, filtered/sorted/paged server-side.
///
/// Paging is server-side because the alternative is shipping the user's entire
/// vocabulary on every visit. Sorting must be too, then: a client that holds
/// twenty of five thousand rows cannot order them.
///
/// Urgency comes from savi-core's `word_standings`, which routes through the
/// same `assemble_session` the reviewer uses — so the list and the flashcard
/// queue can never disagree about which word is more urgent.
pub async fn get_words_list(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
    axum::extract::Query(q): axum::extract::Query<WordListQuery>,
) -> ApiResult<Json<WordListResponse>> {
    let handler_started = std::time::Instant::now();
    let limit = q.limit.unwrap_or(20).clamp(1, 200);
    let offset = q.offset.unwrap_or(0);
    let bucket_filter = match q.bucket.as_deref() {
        None | Some("") | Some("all") => None,
        Some("new") => Some(Bucket::New),
        Some("word_box") => Some(Bucket::WordBox),
        Some("known") => Some(Bucket::Known),
        Some(other) => {
            return Err(ApiError::bad_request(format!(
                "unknown bucket: {other}"
            )))
        }
    };
    let sort = q.sort.as_deref().unwrap_or("urgent");
    if !matches!(
        sort,
        "urgent" | "proficiency" | "recent" | "alpha" | "exposures"
    ) {
        return Err(ApiError::bad_request(format!("unknown sort: {sort}")));
    }

    // SV-26: one shared fold serves BOTH halves this endpoint needs — the
    // vocab inventory and the FSRS deck — instead of replaying the user's
    // whole history twice per page load.
    let projections = projections(&state, &user, &lang).await?;
    let deck = &projections.deck;

    let mut rows_src = savi_core::vocab::inventory_from_aggs(&projections.aggs);

    let now = now_ms();
    let throughput = deck.throughput_per_day(
        now,
        THROUGHPUT_WINDOW_DAYS,
        DEFAULT_THROUGHPUT,
    );
    let values = word_values(&lang, &projections.aggs);
    let scoring =
        review::SessionScoring::new(&values, tokens_per_day(&projections.aggs));
    // The list describes every tracked word, so it must NOT apply the session's
    // due gate — a word that is not due still needs a row.
    let scoring = scoring.including_not_due();
    let standings = review::word_standings(
        deck,
        review::Direction::Comprehension,
        now,
        throughput,
        &scoring,
        |lemma| review::is_probable_proper_noun(deck, lemma),
    );
    let proficiency = review::proficiency_map(deck, now);
    // The same read-time promotion the coverage chart applies, for the same
    // reason: buckets classify on explicit evidence only, so without it a word
    // the scheduler considers finished still reads as "learning" here.
    let mut known =
        review::known_lemmas(&deck, review::Direction::Comprehension);
    known.retain(|lemma| {
        projections
            .aggs
            .get(lemma)
            .is_none_or(|a| a.knowledge_bucket != Some(Bucket::WordBox))
    });

    if let Some(want) = bucket_filter {
        rows_src.retain(|e| {
            let bucket =
                if e.bucket != Bucket::Known && known.contains(&e.lemma) {
                    Bucket::Known
                } else {
                    e.bucket
                };
            bucket == want
        });
    }
    if let Some(needle) =
        q.q.as_deref().map(str::trim).filter(|s| !s.is_empty())
    {
        let needle = search_key(needle);
        rows_src.retain(|e| search_key(&e.lemma).contains(&needle));
    }

    let mut rows: Vec<WordListRow> = rows_src
        .into_iter()
        .map(|e| {
            let standing = standings.get(&e.lemma);
            WordListRow {
                bucket: if e.bucket != Bucket::Known && known.contains(&e.lemma)
                {
                    Bucket::Known
                } else {
                    e.bucket
                },
                proficiency: proficiency.get(&e.lemma).copied().unwrap_or(0.0),
                urgency: standing.map(|s| s.urgency),
                comprehension_gain: standing.map(|s| s.comprehension_gain),
                stability: standing.map(|s| s.stability),
                difficulty: standing.map(|s| s.difficulty),
                retrievability: standing.map(|s| s.retrievability),
                due_at_ms: standing.map(|s| s.due_at_ms),
                lemma: e.lemma,
                exposures: e.exposures,
                exposure_days: e.exposure_days,
                last_seen_ms: e.last_seen_ms,
            }
        })
        .collect();

    // Every comparison falls back to the lemma, so paging is stable: without a
    // total order, two rows that tie on the key can swap between page requests
    // and the user sees a row twice or never.
    let cmp_f =
        |a: f64, b: f64| b.partial_cmp(&a).unwrap_or(std::cmp::Ordering::Equal);
    rows.sort_by(|a, b| {
        let primary = match sort {
            // Unreviewable words sort last rather than first: `None` must not
            // masquerade as maximally urgent.
            //
            // SV-45: ordered by comprehension gain, the same key the flashcard
            // queue ranks on. The parameter keeps its name — it means "most
            // worth reviewing", which is still exactly what it selects.
            "urgent" => cmp_f(
                a.comprehension_gain.unwrap_or(f64::NEG_INFINITY),
                b.comprehension_gain.unwrap_or(f64::NEG_INFINITY),
            ),
            // weakest first
            "proficiency" => cmp_f(b.proficiency, a.proficiency),
            "recent" => b.last_seen_ms.cmp(&a.last_seen_ms),
            "exposures" => b.exposures.cmp(&a.exposures),
            // "alpha" — the tie-break IS the sort
            _ => std::cmp::Ordering::Equal,
        };
        primary.then_with(|| a.lemma.cmp(&b.lemma))
    });

    let total = rows.len();
    let words = rows.into_iter().skip(offset).take(limit).collect();
    savi_info!(
        "words/list {lang} — served in {:?}",
        handler_started.elapsed()
    );
    Ok(Json(WordListResponse {
        words,
        total,
        offset,
        limit,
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
    let projections = review_deck(&state, &user, &lang).await?;
    let deck = &projections.deck;
    let now = savi_core::event::now_ms();
    Ok(Json(ProficiencyResponse {
        proficiency: review::proficiency_map(&deck, now),
        generated_at: now,
    }))
}

#[cfg(test)]
mod rotation_tests {
    use super::*;

    /// `forms` distinct surfaces, `lines` sentences each — the shape
    /// `Deck::encountered_as` stores: grouped by surface, newest first.
    fn variants(forms: usize, lines: usize) -> Vec<review::EncounterRef> {
        let mut v = Vec::new();
        for f in 0..forms {
            for l in 0..lines {
                v.push(review::EncounterRef {
                    surface: format!("form{f}"),
                    source: Some(format!("episode:E:line:{f}-{l}")),
                    at_ms: 1_700_000_000_000 + (f * 10 + l) as i64,
                });
            }
        }
        v
    }

    fn opens_on(vs: &[review::EncounterRef], offset: u64) -> String {
        card_contexts(vs, offset)[0].surface.clone()
    }

    /// The form a card prompts with must actually vary across the days a card
    /// is REVIEWED on — which are spaced, not consecutive.
    ///
    /// The first implementation used `(seed ^ hash) % n` directly. `seed`
    /// embeds the day number, so with 8 forms the index was
    /// `low3(day) ^ low3(hash)` — and a card on an 8-day interval (an entirely
    /// ordinary FSRS interval) drew the SAME form at every single review,
    /// forever. This test fails loudly on that. Still load-bearing now that
    /// the offset picks the STARTING form rather than the only one.
    #[test]
    fn form_rotation_does_not_alias_with_regular_review_intervals() {
        let lemma_hash = fxhash("mío");
        for forms in [2usize, 3, 4, 5, 8] {
            let vs = variants(forms, 2);
            for interval in [1i64, 2, 3, 4, 6, 7, 8, 12, 16, 21, 32, 64] {
                let opened: std::collections::HashSet<String> = (0..24)
                    .map(|r| {
                        let day = 20_000 + r * interval;
                        let seed = (day as u64) ^ fxhash("user-abc");
                        opens_on(&vs, mix64(seed ^ lemma_hash))
                    })
                    .collect();
                assert!(
                    opened.len() > 1,
                    "{forms} forms reviewed every {interval}d always opened on \
                         {opened:?}"
                );
            }
        }
    }

    /// Over many cards the forms must open about equally — no form should be
    /// systematically favoured with the earlier (and thus more frequent)
    /// reviews.
    #[test]
    fn form_rotation_is_evenly_distributed() {
        let vs = variants(4, 3);
        let mut counts: HashMap<String, usize> = HashMap::new();
        for lemma in 0..4000 {
            let seed = 20_000u64 ^ fxhash("user-abc");
            *counts
                .entry(opens_on(
                    &vs,
                    mix64(seed ^ fxhash(&format!("lemma{lemma}"))),
                ))
                .or_default() += 1;
        }
        assert_eq!(counts.len(), 4, "every form must open some card");
        let expected = 4000 / 4;
        for (form, &c) in &counts {
            let drift = (c as i64 - expected as i64).abs();
            assert!(
                drift < expected as i64 / 5,
                "{form} opened {c}, expected ~{expected}"
            );
        }
    }

    /// Re-fetching the same session must not reshuffle the prompt.
    #[test]
    fn form_rotation_is_stable_within_a_session() {
        let vs = variants(3, 2);
        let seed = 20_000u64 ^ fxhash("user-abc");
        let key = |cs: Vec<CardContextDto>| -> Vec<(String, Option<String>)> {
            cs.into_iter().map(|c| (c.surface, c.source)).collect()
        };
        let once = key(card_contexts(&vs, mix64(seed ^ fxhash("mío"))));
        let twice = key(card_contexts(&vs, mix64(seed ^ fxhash("mío"))));
        assert_eq!(
            once, twice,
            "the whole rotation is stable, not just its head"
        );
    }

    /// The point of serving a list: the learner's SECOND view of a card in one
    /// sitting is a different word shape, not the same shape in another
    /// sentence.
    #[test]
    fn successive_contexts_walk_distinct_forms() {
        let vs = variants(3, 3);
        let cs = card_contexts(&vs, 0);
        assert_eq!(cs.len(), vs.len(), "every candidate reaches the client");
        let first_three: Vec<_> =
            cs[..3].iter().map(|c| c.surface.as_str()).collect();
        let distinct: std::collections::HashSet<_> =
            first_three.iter().collect();
        assert_eq!(
            distinct.len(),
            3,
            "all three forms before any repeat: {first_three:?}"
        );
    }

    /// `contexts` is additive: `context` stays as its head so a client built
    /// against the old contract keeps working, and the two can never disagree
    /// about what the card opens on.
    #[test]
    fn the_legacy_context_field_is_the_first_rotation_entry() {
        let contexts = card_contexts(&variants(3, 2), 5);
        let card = SessionCardDto {
            lemma: "mío".into(),
            direction: review::Direction::Comprehension,
            urgency: 1.0,
            comprehension_gain: 0.5,
            exploration: false,
            senses: Vec::new(),
            context: contexts.first().cloned(),
            contexts,
        };
        let json = serde_json::to_value(&card).expect("serialize");
        assert_eq!(
            json["context"], json["contexts"][0],
            "old and new clients must agree"
        );

        // A word that reached a card through an import has no encounter behind
        // it, and must not serialise an empty rotation the client would then
        // have to distinguish from "no context at all".
        let bare = SessionCardDto {
            lemma: "mío".into(),
            direction: review::Direction::Comprehension,
            urgency: 1.0,
            comprehension_gain: 0.5,
            exploration: false,
            senses: Vec::new(),
            context: None,
            contexts: Vec::new(),
        };
        let json = serde_json::to_value(&bare).expect("serialize");
        assert!(
            json.get("context").is_none(),
            "no context key when there is none"
        );
        assert!(json.get("contexts").is_none(), "no contexts key either");
    }
}

#[cfg(test)]
mod heard_context_tests {
    use super::*;
    use savi_core::encounter::EncounterContext;

    fn body(json: serde_json::Value) -> HeardTextBody {
        serde_json::from_value(json).expect("HeardTextBody")
    }

    /// Playback exposure has always meant `bare`, and old clients send no
    /// context at all. The field must default to that rather than to whatever
    /// the enum's first variant happens to be after a future reorder.
    #[test]
    fn an_absent_context_still_means_bare() {
        let b = body(serde_json::json!({ "lang": "es", "text": "no es mía" }));
        assert_eq!(b.encounter_context, None);
        assert_eq!(
            b.encounter_context.unwrap_or_default(),
            EncounterContext::Bare
        );
        assert_eq!(b.focus_surface, None);
    }

    #[test]
    fn the_reviewer_shape_round_trips() {
        let b = body(serde_json::json!({
            "lang": "es",
            "text": "No es mía.",
            "source": "review:tts",
            "encounterContext": "line_incidental",
            "focusSurface": "mía",
            "focusContext": "review_audio",
        }));
        assert_eq!(b.encounter_context, Some(EncounterContext::LineIncidental));
        assert_eq!(b.focus_context, Some(EncounterContext::ReviewAudio));
        assert_eq!(b.focus_surface.as_deref(), Some("mía"));
    }

    /// The wire strings are the contract across four stores and the TS mirror.
    #[test]
    fn the_new_contexts_use_their_canonical_strings() {
        assert_eq!(EncounterContext::ReviewAudio.as_str(), "review_audio");
        assert_eq!(
            EncounterContext::LineIncidental.as_str(),
            "line_incidental"
        );
        for c in [
            EncounterContext::ReviewAudio,
            EncounterContext::LineIncidental,
        ] {
            assert_eq!(
                EncounterContext::parse(c.as_str()),
                Some(c),
                "{c:?} must round-trip"
            );
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RecallSample {
    cue: u32,
    reading: Option<u16>,
    listening: Option<u16>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecallMark {
    slot: i16,
    at: i64,
    anchor: i64,
    #[serde(default)]
    samples: Vec<RecallSample>,
    result: Option<bool>,
}

/// The first baseline wins. Later answers belong to that baseline,
/// even after a delayed offline write. A null answer is an explicit skip.
pub async fn episode_recall(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
    Json(mark): Json<RecallMark>,
) -> ApiResult<Json<Vec<RecallMark>>> {
    let invalid = || ApiError::bad_request("invalid episode recall sample");
    if !valid_episode_key(&key)
        || !(0..=10).contains(&mark.slot)
        || mark.anchor <= 0
        || mark.at < mark.anchor
        || mark.at > savi_core::event::now_ms() + 300_000
    {
        return Err(invalid());
    }
    if mark.slot == 0 {
        if mark.result.is_some()
            || mark.at != mark.anchor
            || !(1..=5).contains(&mark.samples.len())
            || mark.samples.windows(2).any(|s| s[0].cue >= s[1].cue)
            || mark.samples.iter().any(|s| {
                s.reading.is_some_and(|n| n > 10000)
                    || s.listening.is_some_and(|n| n > 10000)
            })
        {
            return Err(invalid());
        }
    } else {
        let existing = state.store.recall(&user, &key, 0, None).await?;
        let Some(first) = existing.first() else {
            return Err(invalid());
        };
        let base: RecallMark =
            serde_json::from_str(first).map_err(|_| invalid())?;
        if !mark.samples.is_empty()
            || mark.anchor != base.anchor
            || mark.slot as usize > base.samples.len() * 2
        {
            return Err(invalid());
        }
        // Offline devices may disagree on wall time. Require the prior
        // slot and the same baseline, preserving each actual response time.
        if !existing.iter().any(|s| {
            serde_json::from_str::<RecallMark>(s)
                .is_ok_and(|m| m.slot == mark.slot - 1)
        }) {
            return Err(invalid());
        }
    }
    let record = serde_json::to_string(&mark).map_err(|_| invalid())?;
    let rows = state
        .store
        .recall(&user, &key, mark.slot, Some(&record))
        .await?;
    let data = rows
        .iter()
        .map(|s| serde_json::from_str(s))
        .collect::<Result<Vec<RecallMark>, _>>()
        .map_err(|_| invalid())?;
    Ok(Json(data))
}

/// One small read for the extension and companion. Time is measured today,
/// vocabulary and saves are current totals, due is episode review only.
pub async fn personal_stats(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<EngagementQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let lang = base_lang(q.lang.as_deref().unwrap_or_default());
    let span = q.to_ms.checked_sub(q.from_ms).unwrap_or(0);
    if !(2..=8).contains(&lang.len())
        || !lang.bytes().all(|c| c.is_ascii_lowercase())
        || !(1..=27 * 3_600_000).contains(&span)
        || q.from_ms < 0
    {
        return Err(ApiError::bad_request("expected language and local day"));
    }
    let activity = state
        .store
        .sessions_rolled_up(
            &user,
            Some(&lang),
            q.from_ms,
            q.to_ms,
            DEFAULT_BUCKET_MS,
        )
        .await?;
    let measured = activity
        .iter()
        .filter(|s| {
            !s.source
                .as_deref()
                .is_some_and(|s| s.starts_with(IMPORT_SOURCE_PREFIX))
        })
        .map(|s| s.engaged_ms)
        .sum::<i64>();
    let items = state
        .store
        .watch_review_scoped(
            &user,
            crate::watch_review::ReviewScope::Language(&lang),
        )
        .await?;
    let now = now_ms();
    let saved = items
        .iter()
        .filter(|i| crate::watch_review::is_saved(i))
        .count();
    let due = items
        .iter()
        .filter(|i| {
            !i.dismissed
                && i.state == "scheduled"
                && i.feedback.as_deref() != Some("already_known")
                && i.due_at_ms <= now
        })
        .count();
    let known = if state.analyzers.get(&lang).is_some() {
        let p = projections(&state, &user, &lang).await?;
        Some(
            review::bucket_standings(&p.deck, &p.aggs)
                .values()
                .filter(|s| matches!(s.bucket, Bucket::Known))
                .count(),
        )
    } else {
        None
    };
    Ok(Json(serde_json::json!({
        "lang":lang,"fromMs":q.from_ms,"toMs":q.to_ms,"measuredMs":measured,
        "known":known,"saved":saved,"due":due
    })))
}
