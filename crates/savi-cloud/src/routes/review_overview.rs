use super::{
    projections, review, review_deck, tokens_per_day, word_values, ApiError,
    ApiResult, AppState, Arc, AuthUser, Bucket, Json, Path, ReviewSessionQuery,
    Serialize, State, DEFAULT_THROUGHPUT, THROUGHPUT_WINDOW_DAYS,
};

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
