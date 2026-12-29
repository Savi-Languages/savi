use super::{
    projections, review, review_deck, tokens_per_day, word_values, ApiError,
    ApiResult, AppState, Arc, AuthUser, Bucket, Deserialize, Json, Path,
    Serialize, State,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSessionQuery {
    /// Session card count (the slider). Clamped to [1, 100]; default 20.
    #[serde(default)]
    size: Option<usize>,
    /// "comprehension" (default) or "production".
    #[serde(default)]
    pub(super) mode: Option<String>,
    /// Overview only: the instant "today" began, epoch ms, for the
    /// reviewed-today count.
    ///
    /// The CLIENT names it, because a local day is a calendar fact and this
    /// server performs no calendar arithmetic — the same contract `gainsFrom`
    /// and `/v2/stats/engagement` follow. A UTC day would roll over at 21:00
    /// for a UTC-3 learner and report an evening session as tomorrow's work.
    #[serde(default)]
    pub(super) reviewed_since_ms: Option<i64>,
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
    pub(super) lemma: String,
    pub(super) direction: review::Direction,
    /// Legacy score (SV-20), retained unchanged for wire compatibility.
    /// **No longer the ranking key** — see `comprehension_gain`.
    pub(super) urgency: f64,
    /// SV-45: expected comprehension gained by reviewing this word now, and
    /// the key the session is ordered by. Additive, so a client that ignores
    /// it keeps parsing and simply gets a better-ordered session.
    pub(super) comprehension_gain: f64,
    /// SV-23: drawn by the exploration slice rather than by urgency. The client
    /// echoes it back as the rating's `selection` so the log records how the
    /// card was chosen. Serialized always (not skipped when false) — a client
    /// must be able to tell "urgency" from "field absent, old server".
    pub(super) exploration: bool,
    pub(super) senses: Vec<SessionSenseDto>,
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
    pub(super) context: Option<CardContextDto>,
    /// Every candidate the card could prompt with, already in rotation order
    /// — the client walks it by view, and never has to know about
    /// breadth-first ordering or the day seed.
    ///
    /// All of them rather than a page: at most 8 per card and 20 cards a
    /// session, which is ~16 KB before gzip and irrelevant beside the fold
    /// this response may sit behind. The bound that matters is how many the
    /// CLIENT resolves to text, since each new episode is a sidecar fetch.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) contexts: Vec<CardContextDto>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CardContextDto {
    /// The surface as captured: `mía` where the lemma is `mío`.
    pub(super) surface: String,
    /// Opaque provenance string; `episode:<id>:line:<n>` is the resolvable
    /// shape. The client decides what it can resolve.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) source: Option<String>,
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
pub(super) fn card_contexts(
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
pub(super) const THROUGHPUT_WINDOW_DAYS: i64 = 14;

/// Cold-start reviews/day before any history exists.
pub(super) const DEFAULT_THROUGHPUT: f64 = 20.0;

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
pub(super) fn mix64(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

/// Cheap deterministic string hash for the per-user seed component.
pub(super) fn fxhash(s: &str) -> u64 {
    s.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
        (h ^ b as u64).wrapping_mul(0x1000_0000_01b3)
    })
}
