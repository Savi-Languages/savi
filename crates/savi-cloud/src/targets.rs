//! Episode attention lists. Public profiles are shared; selected words are
//! account-scoped.
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    opensubs::{FetchError, SubtitleQuery},
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use savi_core::{
    event::now_ms, review, subtitle::parse_subtitles, targets::*, vocab::Bucket,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, sync::Arc};

#[derive(Deserialize)]
pub struct TargetQuery {
    pub lang: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetResponse {
    pub profile_hash: String,
    pub deck_version: String,
    pub targets: Vec<TargetWord>,
    pub source: String,
    pub generated_at_ms: i64,
    pub retry_after_ms: Option<i64>,
    pub timing: String,
}
/// Fixed stripes bound lock memory under arbitrary episode requests. A hash
/// collision only serializes independent work; it never shares cached data.
pub struct TargetLocks(Vec<Arc<tokio::sync::Mutex<()>>>);
impl Default for TargetLocks {
    fn default() -> Self {
        Self(
            (0..128)
                .map(|_| Arc::new(tokio::sync::Mutex::new(())))
                .collect(),
        )
    }
}
impl TargetLocks {
    pub fn builder_lock(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        key.hash(&mut h);
        self.0[(h.finish() % self.0.len() as u64) as usize].clone()
    }
}
fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
fn validate(tmdb: i64, season: i32, episode: i32, lang: &str) -> ApiResult<()> {
    if tmdb <= 0
        || !(0..=100).contains(&season)
        || !(1..=1000).contains(&episode)
        || lang.len() > 16
    {
        return Err(ApiError::bad_request("invalid episode identity"));
    }
    Ok(())
}

fn target_language(
    tmdb: i64,
    season: i32,
    episode: i32,
    raw: &str,
) -> ApiResult<String> {
    validate(tmdb, season, episode, raw)?;
    let lang = crate::routes::base_lang(raw);
    if lang.is_empty() {
        return Err(ApiError::bad_request("missing target language"));
    }
    Ok(lang)
}

/// This path deliberately never reads subtitle_uploads. Do not reuse the
/// simulation endpoint: it prioritizes private uploaded subtitles over provider
/// content.
pub async fn public_profile(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
    tmdb: i64,
    season: i32,
    episode: i32,
) -> ApiResult<EpisodeProfile> {
    validate(tmdb, season, episode, lang)?;
    let analyzer = state.analyzers.get(lang).ok_or_else(|| {
        ApiError::not_implemented("No analyzer for this language")
    })?;
    let profile_key =
        format!("{PROFILE_VERSION}:{lang}:{tmdb}:{season}:{episode}");
    let lock = state
        .target_locks
        .builder_lock(&format!("profile:{profile_key}"));
    let _guard = lock.lock().await;
    if let Some(value) = state.store.target_profile_get(&profile_key).await? {
        if let Ok(profile) = serde_json::from_str::<EpisodeProfile>(&value) {
            if profile.lang == lang
                && profile.analyzer_version == PROFILE_VERSION
            {
                return Ok(profile);
            }
        }
    }
    let keys = state.store.api_keys(user, Some("opensubtitles")).await?;
    if keys.is_empty() {
        return Err(ApiError::new(
            StatusCode::PRECONDITION_FAILED,
            "Add an OpenSubtitles API key in Settings to prepare targets.",
        ));
    }
    let now = now_ms();
    for key in keys.iter().filter(|k| k.exhausted_until_ms <= now) {
        let provider = state.subs.clone();
        let api_key = key.key_value.clone();
        let query = SubtitleQuery::Episode {
            lang: lang.into(),
            tmdb_id: tmdb,
            season_number: season,
            episode_number: episode,
        };
        let result = tokio::task::spawn_blocking(move || {
            provider.fetch(&api_key, &query)
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
        match result {
            Ok(download) => {
                if download.content.len() > 2 * 1024 * 1024 {
                    return Err(ApiError::bad_gateway(
                        "Subtitle file exceeds 2 MB",
                    ));
                }
                let profile = tokio::task::spawn_blocking(move || {
                    let lines = parse_subtitles(&download.content)
                        .map_err(|e| ApiError::bad_gateway(e.to_string()))?;
                    if lines.is_empty() {
                        return Err(ApiError::new(
                            StatusCode::NOT_FOUND,
                            "No subtitle cues available",
                        ));
                    }
                    Ok(build_profile(analyzer.as_ref(), &lines))
                })
                .await
                .map_err(|e| ApiError::internal(e.to_string()))??;
                state
                    .store
                    .target_profile_put(
                        &profile_key,
                        &serde_json::to_string(&profile)
                            .map_err(|e| ApiError::internal(e.to_string()))?,
                    )
                    .await?;
                return Ok(profile);
            }
            Err(FetchError::NotFound) => {
                return Err(ApiError::new(
                    StatusCode::NOT_FOUND,
                    "No public subtitles found for this episode",
                ))
            }
            Err(FetchError::Quota) => {
                state
                    .store
                    .api_key_mark_exhausted(
                        user,
                        &key.id,
                        (now.div_euclid(86_400_000) + 1) * 86_400_000,
                    )
                    .await?
            }
            Err(FetchError::Upstream(message)) => {
                return Err(ApiError::bad_gateway(message))
            }
        }
    }
    Err(ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "OpenSubtitles quota exhausted; try after UTC midnight",
    ))
}

pub async fn get_episode_targets(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path((tmdb, season, episode)): Path<(i64, i32, i32)>,
    Query(query): Query<TargetQuery>,
) -> ApiResult<Json<TargetResponse>> {
    let lang = &target_language(tmdb, season, episode, &query.lang)?;
    let profile =
        public_profile(&state, &user, lang, tmdb, season, episode).await?;
    let key = format!("{lang}:{tmdb}:{season}:{episode}");
    let lock = state
        .target_locks
        .builder_lock(&format!("pick:{user}:{key}"));
    let _guard = lock.lock().await;
    // Target reads are infrequent; force the cheap watermark validation so
    // another instance's newly marked-known event is reflected before
    // selecting.
    state.deck_cache.invalidate_user(&user);
    let projections = crate::routes::projections(&state, &user, lang).await?;
    let now = now_ms();
    let version = format!(
        "{}:{}:{}:{}:{}:{SCORER_VERSION}",
        crate::lemma_state::PROJECTION_VERSION,
        projections.folded_through_seq,
        projections.folded_rows,
        projections.knowledge_revision,
        now.div_euclid(86_400_000)
    );
    let profile_hash = hash(
        &serde_json::to_string(&profile)
            .map_err(|e| ApiError::internal(e.to_string()))?,
    );
    if let Some(raw) = state.store.target_pick_get(&user, &key).await? {
        if let Ok(pick) = serde_json::from_str::<TargetResponse>(&raw) {
            if pick.profile_hash == profile_hash
                && pick.deck_version == version
                && pick.retry_after_ms.is_none_or(|retry| retry > now)
            {
                return Ok(Json(pick));
            }
        }
    }
    let known: HashSet<_> =
        review::bucket_standings(&projections.deck, &projections.aggs)
            .into_iter()
            .filter(|(_, s)| s.bucket == Bucket::Known)
            .map(|(lemma, _)| lemma)
            .collect();
    let mut suppressed = HashSet::new();
    for action in state.store.target_feedback(&user, lang, tmdb).await? {
        if action.kind
            == savi_core::encounter::ActionKind::TargetDismissedNotThis
        {
            suppressed.insert(action.lemma);
        } else {
            suppressed.remove(&action.lemma);
        }
    }
    let analyzer = state.analyzers.get(lang).unwrap();
    let bands = crate::frequency::bands_for(lang, analyzer.as_ref());
    let mut shortlist = score_profiles(
        &[(0, &profile)],
        &projections.deck,
        &known,
        &suppressed,
        now,
        &|lemma| bands.and_then(|b| b.band_of(lemma)),
        bands.is_some(),
    );
    let domains = crate::supersense::supersenses_for(lang);
    for target in &mut shortlist {
        target.supersense = domains
            .and_then(|d| d.domain_of(&target.lemma))
            .map(str::to_owned);
    }
    let mut known_by_band = vec![0usize; bands.map_or(0, |b| b.band_count())];
    for lemma in &known {
        if let Some(band) = bands.and_then(|b| b.band_of(lemma)) {
            if let Some(n) = known_by_band.get_mut(band as usize - 1) {
                *n += 1;
            }
        }
    }
    let learner_level = serde_json::json!({"knownByFrequencyBand":known_by_band,
        "hasFrequencyData":bands.is_some()});
    let mut source = "rules";
    if let Some(ai) = state.ai.clone() {
        let candidates = shortlist.clone();
        let language = lang.clone();
        let shows = state.media.clone();
        if let Ok(Some(picked)) = tokio::task::spawn_blocking(move || {
            let show = shows
                .and_then(|metadata| metadata.show_detail(tmdb).ok())
                .map(|show| {
                    serde_json::json!({"title":show.title,
                    "genres":show.genres})
                });
            crate::ai::pick_targets(
                &ai,
                &language,
                &candidates,
                &learner_level,
                show.as_ref(),
            )
        })
        .await
        {
            shortlist = picked;
            source = "ai";
        }
    }
    shortlist.truncate(TARGET_LIMIT);
    if source == "rules" && lang == "ja" {
        shortlist = tokio::task::spawn_blocking(move || {
            for target in &mut shortlist {
                if let Some(entry) =
                    crate::target_dictionary::lookup(&target.lemma).first()
                {
                    target.gloss = entry.senses.first().map(|s| {
                        s.glosses
                            .iter()
                            .take(2)
                            .cloned()
                            .collect::<Vec<_>>()
                            .join("; ")
                    });
                    target.reading = target
                        .reading
                        .clone()
                        .or_else(|| entry.readings.first().cloned());
                }
            }
            shortlist
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    }
    let response = TargetResponse {
        profile_hash,
        deck_version: version,
        targets: shortlist,
        source: source.into(),
        generated_at_ms: now,
        retry_after_ms: (source == "rules").then_some(now + 300_000),
        timing: "approximate-provider-cues".into(),
    };
    state
        .store
        .target_pick_put(
            &user,
            &key,
            &serde_json::to_string(&response)
                .map_err(|e| ApiError::internal(e.to_string()))?,
        )
        .await?;
    Ok(Json(response))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonEpisodeTargets {
    episode: i32,
    targets: Vec<TargetWord>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonTargets {
    episodes: Vec<SeasonEpisodeTargets>,
    top_words: Vec<TargetWord>,
    source: &'static str,
}
/// Rules only, reading already cached PUBLIC profiles. An empty cache is an
/// ordinary empty result, never an implicit provider download on the watchlist.
pub async fn get_season_targets(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path((tmdb, season)): Path<(i64, i32)>,
    Query(query): Query<TargetQuery>,
) -> ApiResult<Json<SeasonTargets>> {
    let lang = &target_language(tmdb, season, 1, &query.lang)?;
    let analyzer = state.analyzers.get(lang).ok_or_else(|| {
        ApiError::not_implemented("No analyzer for this language")
    })?;
    let prefix = format!("{PROFILE_VERSION}:{lang}:{tmdb}:{season}:");
    let mut profiles: Vec<(i32, EpisodeProfile)> = state
        .store
        .target_season_profiles(&prefix)
        .await?
        .into_iter()
        .filter_map(|(key, raw)| {
            let episode = key.strip_prefix(&prefix)?.parse::<i32>().ok()?;
            let profile: EpisodeProfile = serde_json::from_str(&raw).ok()?;
            ((1..=1000).contains(&episode)
                && profile.lang == *lang
                && profile.analyzer_version == PROFILE_VERSION)
                .then_some((episode, profile))
        })
        .collect();
    profiles.sort_by_key(|(n, _)| *n);
    if profiles.is_empty() {
        return Ok(Json(SeasonTargets {
            episodes: vec![],
            top_words: vec![],
            source: "rules",
        }));
    }
    state.deck_cache.invalidate_user(&user);
    let p = crate::routes::projections(&state, &user, lang).await?;
    let known = review::bucket_standings(&p.deck, &p.aggs)
        .into_iter()
        .filter(|(_, s)| s.bucket == Bucket::Known)
        .map(|(l, _)| l)
        .collect();
    let suppressed = state
        .store
        .target_feedback(&user, lang, tmdb)
        .await?
        .into_iter()
        .map(|a| a.lemma)
        .collect();
    let bands = crate::frequency::bands_for(lang, analyzer.as_ref());
    let now = now_ms();
    let rank = |profiles: &[(u32, &EpisodeProfile)], limit: usize| {
        let mut targets = score_profiles(
            profiles,
            &p.deck,
            &known,
            &suppressed,
            now,
            &|l| bands.and_then(|b| b.band_of(l)),
            bands.is_some(),
        );
        targets.truncate(limit);
        targets
    };
    // Watchlist usefulness sums the season without privileging a starting
    // episode.
    let top_words =
        rank(&profiles.iter().map(|(_, p)| (0, p)).collect::<Vec<_>>(), 5);
    let episodes = profiles
        .iter()
        .map(|(episode, _)| {
            let future = profiles
                .iter()
                .filter(|(n, _)| n >= episode)
                .map(|(n, p)| ((n - episode) as u32, p))
                .collect::<Vec<_>>();
            SeasonEpisodeTargets {
                episode: *episode,
                targets: rank(&future, TARGET_LIMIT),
            }
        })
        .collect();
    Ok(Json(SeasonTargets {
        episodes,
        top_words,
        source: "rules",
    }))
}

#[derive(Deserialize)]
pub struct CheckTargetsBody {
    lang: String,
    tmdb: i64,
    lemmas: Vec<String>,
}
/// Fresh, bounded eligibility read for automatic mining. No provider or AI
/// work.
pub async fn check_targets(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<CheckTargetsBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let lang = target_language(body.tmdb, 1, 1, &body.lang)?;
    if body.lemmas.len() > 15
        || body.lemmas.iter().any(|l| l.is_empty() || l.len() > 256)
    {
        return Err(ApiError::bad_request(
            "expected at most 15 bounded lemmas",
        ));
    }
    state.deck_cache.invalidate_user(&user);
    let p = crate::routes::projections(&state, &user, &lang).await?;
    let standings = review::bucket_standings(&p.deck, &p.aggs);
    let suppressed: HashSet<_> = state
        .store
        .target_feedback(&user, &lang, body.tmdb)
        .await?
        .into_iter()
        .map(|a| a.lemma)
        .collect();
    let eligible: Vec<_> = body
        .lemmas
        .into_iter()
        .filter(|l| {
            !suppressed.contains(l)
                && standings.get(l).is_none_or(|s| s.bucket != Bucket::Known)
        })
        .collect();
    let settings = state.store.settings(&user).await?;
    let export = settings
        .get("saviAutoMineToAnki")
        .is_some_and(|row| row.value == serde_json::json!(true));
    Ok(Json(serde_json::json!({"account":user,
            "eligible":eligible,
            "autoMineToAnki":export})))
}
