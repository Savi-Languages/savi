use super::{
    now_ms, savi_info, ApiError, ApiResult, AppState, Arc, AuthUser,
    Deserialize, HashMap, Json, LemmaCount, Serialize, State,
};

/// A season's simulate payload can be MBs of lemma counts; axum's 2 MiB
/// default would clip long seasons.
pub const SIMULATE_BODY_LIMIT: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulateShowBody {
    lang: String,
    tmdb_id: i64,
    /// `"tv"` or `"movie"` (SV-48). Omitted = `"tv"`, so every pre-SV-48
    /// client (which never sends this field) keeps simulating a series.
    #[serde(default = "default_media_type")]
    media_type: String,
    /// Required for `"tv"`, absent for `"movie"` — validated in
    /// `post_simulate`, not here: the store column is nullable, so nothing
    /// downstream catches a missing season on its own.
    #[serde(default)]
    season_number: Option<i32>,
    title: String,
    #[serde(default)]
    poster_url: Option<String>,
    #[serde(default)]
    rating: Option<f64>,
    #[serde(default)]
    genres: Vec<String>,
    reviews_per_day: f64,
    view_minutes_per_day: f64,
    /// Watch with inline glossing on — the extension's default posture, so
    /// omitted means true. Users turn it off to simulate harder, unaided
    /// watching; the choice rides the watchlist row because it changes how
    /// `knownRatio` reads.
    #[serde(default = "default_true")]
    watch_glossed: bool,
    episodes: Vec<SimEpisodeIn>,
}

fn default_true() -> bool {
    true
}

pub(super) fn default_media_type() -> String {
    "tv".to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimEpisodeIn {
    episode_number: i32,
    /// The FINAL runtime (TMDB value or the user's edit of a missing one).
    runtime_minutes: f64,
    token_count: u64,
    speaking_ms: i64,
    lemma_counts: Vec<LemmaCount>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulationSummary {
    id: String,
    lang: String,
    tmdb_id: i64,
    /// `"tv"` or `"movie"` (SV-48).
    media_type: String,
    /// `None` for a film, which has no season.
    season_number: Option<i32>,
    title: String,
    poster_url: Option<String>,
    rating: Option<f64>,
    genres: Vec<String>,
    episode_count: i32,
    total_runtime_minutes: f64,
    known_ratio: f64,
    gain_per_hour: f64,
    gained_count: i32,
    /// New words the show introduces into the review pipeline (no prior
    /// card). `gained_count` is the subset predicted to reach 21d stability
    /// within the settle horizon.
    seeded_count: i32,
    words_per_minute: f64,
    speaking_ms: i64,
    token_count: i64,
    reviews_per_day: f64,
    view_minutes_per_day: f64,
    watch_glossed: bool,
    sim_days: i32,
    created_at_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulationDetail {
    #[serde(flatten)]
    summary: SimulationSummary,
    /// False for languages without frequency data — the client hides the
    /// distribution panel, while core metrics still stand. Supersenses are
    /// optional inside an otherwise available distribution.
    distribution_available: bool,
    gain_bands: Vec<GainBandDto>,
    /// Gains with no frequency-band assignment (off-list words). Only
    /// meaningful when `distribution_available`.
    gain_off_list: i64,
    gain_supersenses: Vec<GainSupersenseDto>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GainBandDto {
    /// 1-based 1000-lemma band.
    band: i32,
    /// "1–1000" style display label.
    label: String,
    count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GainSupersenseDto {
    /// WordNet lexicographer domain, e.g. `noun.food`.
    domain: String,
    label: String,
    count: i64,
}

pub(super) fn summary_dto(
    row: crate::store::ShowSimulationRow,
    genres: Vec<String>,
) -> SimulationSummary {
    SimulationSummary {
        id: row.id,
        lang: row.lang,
        tmdb_id: row.tmdb_id,
        media_type: row.media_type,
        season_number: row.season_number,
        title: row.title,
        poster_url: row.poster_url,
        rating: row.rating,
        genres,
        episode_count: row.episode_count,
        total_runtime_minutes: row.total_runtime_minutes,
        known_ratio: row.known_ratio,
        gain_per_hour: row.gain_per_hour,
        gained_count: row.gained_count,
        seeded_count: row.seeded_count,
        words_per_minute: row.words_per_minute,
        speaking_ms: row.speaking_ms,
        token_count: row.token_count,
        reviews_per_day: row.reviews_per_day,
        view_minutes_per_day: row.view_minutes_per_day,
        watch_glossed: row.watch_glossed,
        sim_days: row.sim_days,
        created_at_ms: row.created_at_ms,
    }
}

pub(super) fn detail_dto(
    row: crate::store::ShowSimulationRow,
    genres: Vec<String>,
    gains: &[crate::store::SimGainRow],
    distribution_available: bool,
) -> SimulationDetail {
    use std::collections::BTreeMap;
    let mut bands: BTreeMap<i32, i64> = BTreeMap::new();
    let mut off_list = 0i64;
    let mut domains: HashMap<String, i64> = HashMap::new();
    for gain in gains {
        match gain.band {
            Some(band) => *bands.entry(band).or_default() += 1,
            None => off_list += 1,
        }
        if let Some(domain) = &gain.supersense {
            *domains.entry(domain.clone()).or_default() += 1;
        }
    }
    let gain_bands = if distribution_available {
        bands
            .into_iter()
            .map(|(band, count)| GainBandDto {
                band,
                label: format!(
                    "{}–{}",
                    (band as i64 - 1) * 1000 + 1,
                    band as i64 * 1000
                ),
                count,
            })
            .collect()
    } else {
        Vec::new()
    };
    let mut gain_supersenses: Vec<GainSupersenseDto> = domains
        .into_iter()
        .map(|(domain, count)| GainSupersenseDto {
            label: crate::supersense::pretty(&domain),
            domain,
            count,
        })
        .collect();
    gain_supersenses.sort_by(|a, b| {
        b.count.cmp(&a.count).then_with(|| a.domain.cmp(&b.domain))
    });
    SimulationDetail {
        summary: summary_dto(row, genres),
        distribution_available,
        gain_bands,
        gain_off_list: if distribution_available { off_list } else { 0 },
        gain_supersenses,
    }
}

/// The user's `review.glossThreshold` setting — the same number real
/// watching glosses against (default 0.8, mirroring the extension).
async fn gloss_threshold(state: &AppState, user: &str) -> f64 {
    match state.store.settings(user).await {
        Ok(settings) => settings
            .get("review")
            .and_then(|row| row.value.get("glossThreshold"))
            .and_then(|v| v.as_f64())
            .filter(|t| (0.0..=1.0).contains(t))
            .unwrap_or(0.8),
        Err(_) => 0.8,
    }
}

/// `POST /v2/shows/simulate` — the staged pipeline's final compute call: run
/// the combined + counterfactual FSRS simulation over the posted per-episode
/// payloads against the user's current deck, persist the result (REPLACE on
/// user+lang+show+season), answer the full detail. See
/// docs/learning/show-simulation.md.
pub async fn post_simulate(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<SimulateShowBody>,
) -> ApiResult<Json<SimulationDetail>> {
    if body.episodes.is_empty() {
        return Err(ApiError::bad_request("episodes must not be empty"));
    }
    if body.view_minutes_per_day <= 0.0 {
        return Err(ApiError::bad_request(
            "viewMinutesPerDay must be positive",
        ));
    }
    if body.episodes.iter().any(|e| e.runtime_minutes <= 0.0) {
        return Err(ApiError::bad_request(
            "every episode needs a positive runtimeMinutes",
        ));
    }
    let title = body.title.trim().to_string();
    if title.is_empty() {
        return Err(ApiError::bad_request("title is required"));
    }
    // SV-48: pair mediaType with what it implies. The store's season column
    // is nullable now, so nothing below this catches a "tv" request that
    // forgot seasonNumber on its own.
    match body.media_type.as_str() {
        "tv" => {
            if body.season_number.is_none() {
                return Err(ApiError::bad_request(
                    "seasonNumber is required for a series",
                ));
            }
        }
        "movie" => {
            if body.episodes.len() != 1 {
                return Err(ApiError::bad_request(
                    "a movie simulates exactly one episode",
                ));
            }
            if body.season_number.is_some() {
                return Err(ApiError::bad_request(
                    "seasonNumber must be absent for a movie",
                ));
            }
        }
        other => {
            return Err(ApiError::bad_request(format!(
                "unknown mediaType {other:?}"
            )));
        }
    }
    let Some(analyzer) = state.analyzers.get(&body.lang) else {
        return Err(ApiError::not_implemented(format!(
            "no analyzer for language {:?}",
            body.lang
        )));
    };

    let fold_started = std::time::Instant::now();
    let deck = crate::routes::review_deck(&state, &user, &body.lang).await?;
    let fold_ms = fold_started.elapsed().as_millis();
    let episodes: Vec<savi_core::simulate::EpisodeCorpus> = body
        .episodes
        .iter()
        .map(|e| savi_core::simulate::EpisodeCorpus {
            episode_number: e.episode_number.max(0) as u32,
            runtime_minutes: e.runtime_minutes,
            token_count: e.token_count,
            speaking_ms: e.speaking_ms.max(0),
            lemma_counts: e
                .lemma_counts
                .iter()
                .map(|c| (c.lemma.clone(), c.count))
                .collect(),
        })
        .collect();
    let params = savi_core::simulate::SimParams {
        reviews_per_day: body.reviews_per_day.clamp(0.0, 500.0),
        view_minutes_per_day: body.view_minutes_per_day,
        watch_glossed: body.watch_glossed,
        gloss_threshold: gloss_threshold(&state, &user).await,
        now_ms: now_ms(),
        seed: sim_seed(&user, body.tmdb_id, body.season_number),
    };

    // Probable proper nouns from the CORPUS's own case evidence — the deck
    // heuristic below only knows words the user has captured, so without
    // this a season "teaches" its own cast list (character names were the
    // top off-list gains in the field). Same 80% bar as the deck heuristic,
    // over mid-cue occurrences only (cue-initial capitalization is just
    // Spanish orthography), with a floor of 3 sightings so a rare word seen
    // capitalized once or twice isn't condemned.
    let mut case_tallies: HashMap<&str, (u64, u64)> = HashMap::new();
    for episode in &body.episodes {
        for c in &episode.lemma_counts {
            let tally = case_tallies.entry(c.lemma.as_str()).or_default();
            tally.0 += u64::from(c.mid_cue_count);
            tally.1 += u64::from(c.mid_cue_upper);
        }
    }
    let corpus_names: std::collections::HashSet<String> = case_tallies
        .into_iter()
        .filter(|(_, (mid, upper))| {
            *mid >= 3 && *upper as f64 / *mid as f64 > 0.8
        })
        .map(|(lemma, _)| lemma.to_string())
        .collect();

    // CPU-bound double run off the async runtime.
    // SV-45: the reviewer's ranking needs the language, for the frequency-list
    // prior on word value.
    let sim_lang = body.lang.clone();
    let sim_started = std::time::Instant::now();
    let outcome = tokio::task::spawn_blocking(move || {
        savi_core::simulate::simulate_show(
            &deck.deck,
            &sim_lang,
            &episodes,
            &params,
            |lemma| {
                corpus_names.contains(lemma)
                    || savi_core::review::is_probable_proper_noun(
                        &deck.deck, lemma,
                    )
            },
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("simulate task panicked: {e}")))?;
    let sim_ms = sim_started.elapsed().as_millis();

    let bands = crate::frequency::bands_for(&body.lang, analyzer.as_ref());
    let supersenses = crate::supersense::supersenses_for(&body.lang);
    let gains: Vec<crate::store::SimGainRow> = outcome
        .gained
        .iter()
        .map(|g| crate::store::SimGainRow {
            lemma: g.lemma.clone(),
            end_stability_days: g.end_stability_days,
            band: bands.and_then(|b| b.band_of(&g.lemma)).map(|b| b as i32),
            supersense: supersenses
                .and_then(|s| s.domain_of(&g.lemma))
                .map(str::to_string),
        })
        .collect();

    let gain_per_hour = if outcome.total_runtime_minutes > 0.0 {
        outcome.gained.len() as f64 / (outcome.total_runtime_minutes / 60.0)
    } else {
        0.0
    };
    let row = crate::store::ShowSimulationRow {
        id: uuid::Uuid::new_v4().to_string(),
        lang: body.lang.clone(),
        tmdb_id: body.tmdb_id,
        media_type: body.media_type.clone(),
        season_number: body.season_number,
        title,
        poster_url: body.poster_url.clone(),
        rating: body.rating,
        episode_count: body.episodes.len() as i32,
        total_runtime_minutes: outcome.total_runtime_minutes,
        known_ratio: outcome.known_ratio,
        gain_per_hour,
        gained_count: outcome.gained.len() as i32,
        seeded_count: outcome.seeded as i32,
        words_per_minute: outcome.words_per_minute,
        speaking_ms: outcome.speaking_ms,
        token_count: outcome.token_count as i64,
        reviews_per_day: body.reviews_per_day.clamp(0.0, 500.0),
        view_minutes_per_day: body.view_minutes_per_day,
        watch_glossed: body.watch_glossed,
        sim_days: outcome.sim_days as i32,
        created_at_ms: now_ms(),
    };
    let genres: Vec<String> = body
        .genres
        .iter()
        .map(|g| g.trim().to_string())
        .filter(|g| !g.is_empty())
        .take(10)
        .collect();
    let put_started = std::time::Instant::now();
    state
        .store
        .simulation_put(&user, row.clone(), &genres, &gains)
        .await
        .map_err(|e| {
            ApiError::internal(format!("simulation store write: {e}"))
        })?;
    // One ops line per simulation, so a slow stage is attributable from the
    // server log alone (a field report of "hung then 500" cost a diagnosis
    // round trip without this).
    savi_info!(
        "simulate: {} eps, deck fold {fold_ms}ms, sim {sim_ms}ms, store {}ms — \
             seeded {}, gained {}",
        body.episodes.len(),
        put_started.elapsed().as_millis(),
        outcome.seeded,
        outcome.gained.len(),
    );
    Ok(Json(detail_dto(row, genres, &gains, bands.is_some())))
}

/// Deterministic per-user-per-show seed, so a same-day re-run over unchanged
/// word data reproduces its result exactly (std's SipHash keys are fixed for
/// `DefaultHasher::new`, so this is stable across processes and builds of
/// the same std). `season_number` is `None` for a film (SV-48) — folded to
/// the plain `i32` sentinel `-1` (the same `COALESCE(season_number, -1)` the
/// store's identity index uses, 0020) rather than hashed as `Option<i32>`
/// directly: `Option::hash` writes a discriminant byte before the value, so
/// hashing the `Option` would have shifted the seed for every TV season
/// simulated before this change, breaking "a same-day re-run is
/// byte-identical" across the upgrade. Hashing the unwrapped sentinel
/// reproduces the exact pre-SV-48 seed for every `"tv"` row, and a movie
/// (`-1`) never collides with a real season (TMDB seasons are never
/// negative).
pub(super) fn sim_seed(
    user: &str,
    tmdb_id: i64,
    season_number: Option<i32>,
) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (user, tmdb_id, season_number.unwrap_or(-1)).hash(&mut hasher);
    hasher.finish()
}
