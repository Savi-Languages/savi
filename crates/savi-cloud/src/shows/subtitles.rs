use super::{
    default_media_type, next_utc_midnight_ms, now_ms, parse_subtitles,
    speaking_time_ms, ApiError, ApiResult, AppState, Arc, AuthUser,
    Deserialize, FetchError, HashMap, Json, Serialize, State, StatusCode,
    SubtitleLine, SubtitleQuery,
};

/// One processed episode — what the client holds between the staged fetches
/// and posts back to `/v2/shows/simulate`. Serialize AND Deserialize: the
/// same shape goes out here and comes back there.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodePayload {
    pub episode_number: i32,
    /// Analyzer-reportable lemma → occurrences, first-seen order.
    pub lemma_counts: Vec<LemmaCount>,
    /// RAW whitespace tokens, function words included — the WPM numerator.
    pub token_count: u64,
    /// Overlap-merged cue time (silences excluded) — the WPM denominator.
    pub speaking_ms: i64,
    pub cue_count: usize,
    pub subtitle_file_name: Option<String>,
    /// Where the file came from: `"upload"` (the user's own cached file) or
    /// `"opensubtitles"`. Uploads outrank the provider on fetch.
    pub source: String,
}

/// `EpisodePayload::source` values.
const SOURCE_UPLOAD: &str = "upload";

const SOURCE_OPENSUBTITLES: &str = "opensubtitles";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LemmaCount {
    pub lemma: String,
    pub count: u32,
    /// Occurrences NOT in cue-initial position (where Spanish capitalizes
    /// everything), and how many of those were capitalized anyway — the
    /// evidence the simulation uses to spot character names it never met in
    /// the user's capture history. Old payloads default to 0 = no evidence.
    #[serde(default)]
    pub mid_cue_count: u32,
    #[serde(default)]
    pub mid_cue_upper: u32,
}

use savi_core::subtitle::scrub_cc;

/// Tokenize + lemmatize parsed cues into the per-episode payload. 501 when
/// no analyzer exists for `lang` (same rule as every Level-2 route).
fn process_lines(
    state: &AppState,
    lang: &str,
    episode_number: i32,
    lines: &[SubtitleLine],
    file_name: Option<String>,
    source: &str,
) -> ApiResult<EpisodePayload> {
    let Some(analyzer) = state.analyzers.get(lang) else {
        return Err(ApiError::not_implemented(format!(
            "no analyzer for language {lang:?}"
        )));
    };
    #[derive(Default)]
    struct Tally {
        count: u32,
        mid_cue_count: u32,
        mid_cue_upper: u32,
    }
    let mut order: Vec<String> = Vec::new();
    let mut counts: HashMap<String, Tally> = HashMap::new();
    let mut token_count: u64 = 0;
    for line in lines {
        let dialogue = scrub_cc(&line.text);
        token_count += dialogue.split_whitespace().count() as u64;
        // analyze (not reportable_lemmas): positions matter — the first token
        // of a cue is capitalized because Spanish capitalizes sentence
        // starts, so only mid-cue tokens carry case evidence about names.
        for (position, token) in
            analyzer.analyze(&dialogue).into_iter().enumerate()
        {
            if !token.is_reportable() {
                continue;
            }
            let tally = match counts.get_mut(&token.lemma) {
                Some(t) => t,
                None => {
                    order.push(token.lemma.clone());
                    counts.entry(token.lemma.clone()).or_default()
                }
            };
            tally.count += 1;
            if position > 0 {
                tally.mid_cue_count += 1;
                if token.surface.chars().next().is_some_and(char::is_uppercase)
                {
                    tally.mid_cue_upper += 1;
                }
            }
        }
    }
    Ok(EpisodePayload {
        episode_number,
        lemma_counts: order
            .into_iter()
            .map(|lemma| {
                let tally = &counts[&lemma];
                LemmaCount {
                    count: tally.count,
                    mid_cue_count: tally.mid_cue_count,
                    mid_cue_upper: tally.mid_cue_upper,
                    lemma,
                }
            })
            .collect(),
        token_count,
        speaking_ms: speaking_time_ms(lines),
        cue_count: lines.len(),
        subtitle_file_name: file_name,
        source: source.to_string(),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSubtitlesBody {
    lang: String,
    tmdb_id: i64,
    season_number: i32,
    episode_number: i32,
}

/// `POST /v2/shows/episode-subtitles` — fetch + process ONE episode's
/// subtitles from OpenSubtitles under the user's own keys, rotating past
/// quota-exhausted ones. Nothing is persisted; the payload goes back to the
/// client (the staged pipeline's progress unit). Kept byte-identical for
/// shipped desktop builds (SV-48); delegates to `fetch_subtitles` below.
///
/// Status vocabulary (the UI branches on these BEFORE its generic error
/// copy): 412 = no key stored → settings prompt; 404 = no subtitles → upload
/// fallback; 429 = every key exhausted (message carries the reset); 502 =
/// upstream trouble, retryable; 501 = no analyzer for the language.
pub async fn post_episode_subtitles(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<EpisodeSubtitlesBody>,
) -> ApiResult<Json<EpisodePayload>> {
    let query = SubtitleQuery::Episode {
        lang: body.lang,
        tmdb_id: body.tmdb_id,
        season_number: body.season_number,
        episode_number: body.episode_number,
    };
    fetch_subtitles(&state, &user, query).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSubtitlesBody {
    lang: String,
    #[serde(default = "default_media_type")]
    media_type: String,
    tmdb_id: i64,
    #[serde(default)]
    season_number: Option<i32>,
    #[serde(default)]
    episode_number: Option<i32>,
}

/// `POST /v2/media/subtitles` — the media-type-neutral fetch route (SV-48):
/// same pipeline as `/v2/shows/episode-subtitles`, but the query can name a
/// whole film instead of one episode. A `"tv"` request still needs
/// `seasonNumber` + `episodeNumber`; a `"movie"` one needs neither — TMDB
/// films have no season/episode concept, and OpenSubtitles' own `Movie` arm
/// omits those params entirely rather than sending zeros (see opensubs.rs).
pub async fn post_media_subtitles(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<MediaSubtitlesBody>,
) -> ApiResult<Json<EpisodePayload>> {
    let query = match body.media_type.as_str() {
        "tv" => {
            let (Some(season_number), Some(episode_number)) =
                (body.season_number, body.episode_number)
            else {
                return Err(ApiError::bad_request(
                    "seasonNumber and episodeNumber are required for a series",
                ));
            };
            SubtitleQuery::Episode {
                lang: body.lang,
                tmdb_id: body.tmdb_id,
                season_number,
                episode_number,
            }
        }
        "movie" => SubtitleQuery::Movie {
            lang: body.lang,
            tmdb_id: body.tmdb_id,
        },
        other => {
            return Err(ApiError::bad_request(format!(
                "unknown mediaType {other:?}"
            )))
        }
    };
    fetch_subtitles(&state, &user, query).await
}

/// Shared subtitle fetch/process pipeline (SV-48): analyzer check, then the
/// user's own cached upload (Episode arm only — `subtitle_uploads`' primary
/// key is `(user_id, lang, tmdb_id, season_number, episode_number)` with
/// `season_number`/`episode_number` both `NOT NULL`, so a film — which has
/// neither — has nowhere to cache to without a schema change; deferred, not
/// declined), then key rotation across OpenSubtitles. A film's payload
/// always reports `episodeNumber: 1` — the same "one element" convention
/// `post_simulate` uses for a movie's `episodes` array.
async fn fetch_subtitles(
    state: &Arc<AppState>,
    user: &str,
    query: SubtitleQuery,
) -> ApiResult<Json<EpisodePayload>> {
    let lang = query.lang().to_string();
    // Analyzer check first: a missing language must not consume quota.
    if state.analyzers.get(&lang).is_none() {
        return Err(ApiError::not_implemented(format!(
            "no analyzer for language {lang:?}"
        )));
    }

    // The user's own cached upload outranks OpenSubtitles: it is exactly the
    // file they chose, costs no quota, and answers even with no key stored —
    // so key checks come after. (Content was validated at upload time; a
    // parse failure here would mean a served-format regression, worth a 500.)
    let (episode_number, upload) = match &query {
        SubtitleQuery::Episode {
            tmdb_id,
            season_number,
            episode_number,
            ..
        } => {
            let upload = state
                .store
                .subtitle_upload_get(
                    user,
                    &lang,
                    *tmdb_id,
                    *season_number,
                    *episode_number,
                )
                .await?;
            (*episode_number, upload)
        }
        SubtitleQuery::Movie { .. } => (1, None),
    };
    if let Some(upload) = upload {
        let lines = parse_subtitles(&upload.content).map_err(|e| {
            ApiError::internal(format!("cached upload no longer parses: {e}"))
        })?;
        return process_lines(
            state,
            &lang,
            episode_number,
            &lines,
            upload.file_name,
            SOURCE_UPLOAD,
        )
        .map(Json);
    }
    let keys = state.store.api_keys(user, Some("opensubtitles")).await?;
    if keys.is_empty() {
        return Err(ApiError::new(
            StatusCode::PRECONDITION_FAILED,
            "no OpenSubtitles API key. Add one in Settings",
        ));
    }
    let now = now_ms();
    let usable: Vec<_> = keys
        .iter()
        .filter(|k| k.exhausted_until_ms <= now)
        .collect();
    if usable.is_empty() {
        return Err(all_keys_exhausted(&keys));
    }

    for key in usable {
        let subs = state.subs.clone();
        let api_key = key.key_value.clone();
        let q = query.clone();
        let fetched =
            tokio::task::spawn_blocking(move || subs.fetch(&api_key, &q))
                .await
                .map_err(|e| {
                    ApiError::internal(format!("subtitle task: {e}"))
                })?;
        match fetched {
            Ok(download) => {
                let lines =
                    parse_subtitles(&download.content).map_err(|e| {
                        ApiError::bad_gateway(format!(
                            "OpenSubtitles sent an unparseable file: {e}"
                        ))
                    })?;
                if lines.is_empty() {
                    return Err(ApiError::bad_gateway(
                        "OpenSubtitles file held no usable cues",
                    ));
                }
                return process_lines(
                    state,
                    &lang,
                    episode_number,
                    &lines,
                    Some(download.file_name),
                    SOURCE_OPENSUBTITLES,
                )
                .map(Json);
            }
            Err(FetchError::NotFound) => {
                let noun = match &query {
                    SubtitleQuery::Movie { .. } => "film",
                    SubtitleQuery::Episode { .. } => "episode",
                };
                return Err(ApiError::new(
                    StatusCode::NOT_FOUND,
                    format!(
                        "no subtitles on OpenSubtitles for this {noun}. \
                         Upload a file instead"
                    ),
                ));
            }
            Err(FetchError::Quota) => {
                // Park the key until the provider's reset, try the next one.
                state
                    .store
                    .api_key_mark_exhausted(
                        user,
                        &key.id,
                        next_utc_midnight_ms(now),
                    )
                    .await?;
                continue;
            }
            Err(FetchError::Upstream(message)) => {
                return Err(ApiError::bad_gateway(format!(
                    "OpenSubtitles: {message}"
                )));
            }
        }
    }
    let keys = state.store.api_keys(user, Some("opensubtitles")).await?;
    Err(all_keys_exhausted(&keys))
}

fn all_keys_exhausted(keys: &[crate::store::ApiKeyRow]) -> ApiError {
    let reset = keys
        .iter()
        .map(|k| k.exhausted_until_ms)
        .filter(|m| *m > 0)
        .min()
        .unwrap_or(0);
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        format!(
            "every OpenSubtitles key has hit its daily download quota. Resets \
             at UTC midnight \
             (epoch ms {reset}); add another key in Settings to continue now"
        ),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseSubtitlesBody {
    lang: String,
    episode_number: i32,
    #[serde(default)]
    file_name: Option<String>,
    content: String,
    /// With BOTH present, the raw file is cached under its episode identity
    /// and answers future episode-subtitles fetches for it (replace on
    /// re-upload). Absent, the parse is one-shot — nothing persists.
    #[serde(default)]
    tmdb_id: Option<i64>,
    #[serde(default)]
    season_number: Option<i32>,
}

/// Uploaded files can be generous; a season's simulate call is capped
/// separately.
pub const PARSE_BODY_LIMIT: usize = 4 * 1024 * 1024;

/// `POST /v2/shows/parse-subtitles` — the upload fallback: process a
/// user-supplied SRT/VTT file into the same per-episode payload the fetch
/// route returns.
pub async fn post_parse_subtitles(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<ParseSubtitlesBody>,
) -> ApiResult<Json<EpisodePayload>> {
    if body.content.len() > 2 * 1024 * 1024 {
        return Err(ApiError::bad_request(
            "subtitle file too large (2 MB max)",
        ));
    }
    let lines = parse_subtitles(&body.content).map_err(|e| {
        ApiError::bad_request(format!("could not parse subtitle file: {e}"))
    })?;
    if lines.is_empty() {
        return Err(ApiError::bad_request(
            "subtitle file held no usable cues: expected SRT, WebVTT or \
                 TTML/DFXP (Netflix .xml)",
        ));
    }
    // Cache AFTER validation so only files that actually parse are ever
    // served back from the cache.
    if let (Some(tmdb_id), Some(season_number)) =
        (body.tmdb_id, body.season_number)
    {
        state
            .store
            .subtitle_upload_put(
                &user,
                crate::store::SubtitleUploadRow {
                    lang: body.lang.clone(),
                    tmdb_id,
                    season_number,
                    episode_number: body.episode_number,
                    file_name: body.file_name.clone(),
                    content: body.content.clone(),
                    created_at_ms: now_ms(),
                },
            )
            .await?;
    }
    process_lines(
        &state,
        &body.lang,
        body.episode_number,
        &lines,
        body.file_name,
        SOURCE_UPLOAD,
    )
    .map(Json)
}

// ── Handlers: simulate + watchlist CRUD ──────────────────────────────────
