use super::{
    base_lang, now_ms, projections, review, review_deck, savi_info,
    tokens_per_day, word_values, ApiError, ApiResult, AppState, Arc, AuthUser,
    Bucket, BucketReport, Deserialize, HashMap, Json, Path, Serialize, State,
    DEFAULT_THROUGHPUT, THROUGHPUT_WINDOW_DAYS,
};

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

#[derive(Deserialize)]
pub struct BucketsQuery {
    #[serde(default)]
    review: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewDates {
    lang: String,
    due_at_ms: HashMap<String, i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketsResponse {
    /// lemma → bucket (`new` | `word_box` | `known`). Untracked lemmas are
    /// absent.
    buckets: HashMap<String, Bucket>,
    #[serde(skip_serializing_if = "Option::is_none")]
    review: Option<ReviewDates>,
}

fn review_standings(
    lang: &str,
    projections: &crate::deck_cache::Projections,
    now: i64,
) -> HashMap<String, review::WordStanding> {
    let deck = &projections.deck;
    let throughput = deck.throughput_per_day(
        now,
        THROUGHPUT_WINDOW_DAYS,
        DEFAULT_THROUGHPUT,
    );
    let values = word_values(lang, &projections.aggs);
    let scoring =
        review::SessionScoring::new(&values, tokens_per_day(&projections.aggs));
    // The list describes every tracked word, so it must NOT apply the session's
    // due gate — a word that is not due still needs a row.
    let scoring = scoring.including_not_due();
    review::word_standings(
        deck,
        review::Direction::Comprehension,
        now,
        throughput,
        &scoring,
        |lemma| review::is_probable_proper_noun(deck, lemma),
    )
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
    axum::extract::Query(query): axum::extract::Query<BucketsQuery>,
) -> ApiResult<Json<BucketsResponse>> {
    let projections = projections(&state, &user, &lang).await?;
    if !query.review {
        return Ok(Json(BucketsResponse {
            buckets: savi_core::vocab::buckets_from_aggs(&projections.aggs),
            review: None,
        }));
    }
    // Keep the subtitle index local. The server needs only the language.
    let buckets: HashMap<_, _> =
        review::bucket_standings(&projections.deck, &projections.aggs)
            .into_iter()
            .map(|(lemma, row)| (lemma, row.bucket))
            .collect();
    let due_at_ms = review_standings(&lang, &projections, now_ms())
        .into_iter()
        .filter(|(lemma, _)| buckets.contains_key(lemma))
        .map(|(lemma, row)| (lemma, row.due_at_ms))
        .collect();
    Ok(Json(BucketsResponse {
        buckets,
        review: Some(ReviewDates { lang, due_at_ms }),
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
    let standings = review_standings(&lang, &projections, now);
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
