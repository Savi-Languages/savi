use super::{
    assemble_session, due_at_ms, retrievability, urgency, Deck, Direction,
    LemmaCards, SessionScoring, DESIRED_RETENTION, MATURE_STABILITY_DAYS,
    SENSE_CAP,
};
use std::collections::HashMap;

/// Per-lemma proficiency in [0, 1]: exposure-weighted mean of the
/// comprehension pairs' retrievabilities. This is the number the glossing
/// decision consumes (gloss when below the user's threshold).
pub fn proficiency_map(deck: &Deck, now_ms: i64) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != Direction::Comprehension {
            continue;
        }
        let mut num = 0.0f64;
        let mut den = 0.0f64;
        for (key, state) in cards.senses.iter() {
            let w = (cards.exposure.get(key).copied().unwrap_or(0) + 1) as f64;
            num += w * retrievability(state, now_ms);
            den += w;
        }
        if den > 0.0 {
            out.insert(lemma.clone(), num / den);
        }
    }
    out
}

/// Lemmas of `direction` that are **mature** — every presentable sense with a
/// stability of at least [`MATURE_STABILITY_DAYS`].
///
/// This is Anki's maturity line, not a savi invention. Anki calls a card mature
/// at `interval >= 21 days`; under FSRS-4.5 at 0.9 desired retention the
/// interval IS the stability (that is what stability means — see
/// [`due_at_ms`]), so "stability ≥ 21d" and Anki's rule are the same predicate.
/// It also makes savi's two roads into Known agree: an imported Anki card
/// counts as known at `MATURE_INTERVAL_DAYS`, and now so does a word earned
/// here.
///
/// **Why not retrievability ≥ 0.9** (the first implementation): that is a
/// *momentary* property — true immediately after any review or even a single
/// passive exposure, then false again a day later. It answers "would you recall
/// this right now", which is the backlog's question, not "have you learned
/// this". Using it made a word met once five minutes ago read as Known.
/// Stability answers the durable question: this memory holds for three weeks.
/// It rises only through real reinforcement and never decays with mere time.
///
/// The backlog deliberately keeps the retrievability rule — *due* and *known*
/// are different questions, and a word with 2-day stability reviewed an hour
/// ago is neither due nor known.
///
/// Weakest-sense, not a mean: [`proficiency_map`] is exposure-weighted, so a
/// word with one strong and one weak sense averages above any bar while half
/// of it is unlearned. A mean is right for the glossing decision (how well do
/// you know this word, roughly?); Known has to be a floor.
pub fn known_lemmas(
    deck: &Deck,
    direction: Direction,
) -> std::collections::HashSet<String> {
    let mut out = std::collections::HashSet::new();
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir == direction && is_mature(cards) {
            out.insert(lemma.clone());
        }
    }
    out
}

/// One lemma's bucket AND when it last entered that bucket.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BucketStanding {
    pub bucket: crate::vocab::Bucket,
    /// The instant the lemma last entered `bucket` — `None` only when the
    /// projection was restored from rows written before entry tracking
    /// existed. Readers treat `None` as "entered long ago": a gain figure must
    /// never invent progress it cannot evidence.
    pub entered_at_ms: Option<i64>,
}

impl BucketStanding {
    /// Did this lemma enter its current bucket at or after `from_ms`?
    ///
    /// The whole gains row, in one comparison. Note it asks about ENTRY, not
    /// membership: a word that settled into the word box 200 days ago is still
    /// there, and reporting it as this week's progress — which a membership
    /// count does — congratulates the user for standing still.
    pub fn entered_since(&self, from_ms: i64) -> bool {
        self.entered_at_ms.is_some_and(|at| at >= from_ms)
    }
}

/// Every tracked lemma's bucket and entry instant, by the FULL rule: explicit
/// vocab evidence ∪ FSRS maturity.
///
/// This is the one place the two roads into "Known" are joined, so the
/// coverage chart, the summary counts and the gains row all read the same
/// answer — they used to run the join separately, and the gains row ran it
/// four more times over prefixes of the log.
///
/// ## Combining two step functions
///
/// The vocab half knows when *its* answer last changed
/// ([`crate::vocab::LemmaAgg::bucket_since_ms`]); the deck half knows when
/// maturity last flipped ([`Deck::maturity_changed_at`]). The final bucket is
/// a function of both, so its entry instant is derived:
///
/// - **Mature now** → Known. If the vocab half also says Known, the run began
///   at the earlier of the two; otherwise maturity alone carries it, and the
///   run began exactly when maturity did.
/// - **Not mature** → the vocab bucket, entered at the LATER of "the vocab
///   answer settled" and "maturity ended" — a word that dropped out of Known
///   yesterday entered the word box yesterday, not whenever it was last met.
///
/// The residual approximation: a lemma whose two halves alternated with an
/// overlap (vocab Known, then maturity taking over before the vocab evidence
/// lapsed) reports the later of the surviving edges rather than the true start
/// of the combined run. Reconstructing that needs each half's full history,
/// not its last edge. It requires a demotion — the user graduating a word they
/// had marked known, or a lapse dropping a mature sense — so it cannot happen
/// to a word that has only ever moved forwards.
pub fn bucket_standings(
    deck: &Deck,
    aggs: &HashMap<String, crate::vocab::LemmaAgg>,
) -> HashMap<String, BucketStanding> {
    use crate::vocab::Bucket;

    let mut out: HashMap<String, BucketStanding> =
        HashMap::with_capacity(aggs.len());
    for (lemma, agg) in aggs {
        let Some(bucket) = agg.bucket() else { continue };
        if agg.knowledge_bucket.is_some() {
            // Imported coverage has no inferred date; genuine action dates
            // survive. Explicit Learn also beats an old mature card.
            out.insert(
                lemma.clone(),
                BucketStanding {
                    bucket,
                    entered_at_ms: agg.bucket_since_ms,
                },
            );
            continue;
        }
        out.insert(
            lemma.clone(),
            standing(
                bucket,
                agg.bucket_since_ms,
                deck.maturity_changed_at(lemma),
            ),
        );
    }
    // A lemma can be mature with no vocab evidence at all — reviewed into
    // maturity having never been marked or flagged. `aggs` would not list it,
    // and the chart would lose a word the user demonstrably knows.
    for lemma in deck.mature_since.keys() {
        out.entry(lemma.clone()).or_insert(BucketStanding {
            bucket: Bucket::Known,
            entered_at_ms: deck.mature_since.get(lemma).copied(),
        });
    }
    out
}

/// The combination rule, split out so it is testable on its inputs alone.
#[cfg(test)]
pub(super) fn standing(
    vocab_bucket: crate::vocab::Bucket,
    vocab_since_ms: Option<i64>,
    maturity: Option<(bool, i64)>,
) -> BucketStanding {
    use crate::vocab::Bucket;
    match maturity {
        // Mature now: Known, whatever the vocab half says.
        Some((true, mature_at)) if vocab_bucket == Bucket::Known => {
            BucketStanding {
                bucket: Bucket::Known,
                // Both roads lead here; the run began at whichever arrived
                // first.
                entered_at_ms: Some(
                    vocab_since_ms.map_or(mature_at, |v| v.min(mature_at)),
                ),
            }
        }
        Some((true, mature_at)) => BucketStanding {
            bucket: Bucket::Known,
            entered_at_ms: Some(mature_at),
        },
        // Was mature, no longer: the vocab bucket resumed at the later edge.
        Some((false, ended_at)) => BucketStanding {
            bucket: vocab_bucket,
            entered_at_ms: Some(
                vocab_since_ms.map_or(ended_at, |v| v.max(ended_at)),
            ),
        },
        // Never mature: the vocab half is the whole story.
        None => BucketStanding {
            bucket: vocab_bucket,
            entered_at_ms: vocab_since_ms,
        },
    }
}

/// Anki's maturity line for one lemma's cards: every presentable sense at a
/// stability of at least [`MATURE_STABILITY_DAYS`].
///
/// Extracted so [`known_lemmas`] and the fold's transition tracking apply
/// literally the same rule — two copies of this would let the "known" chart
/// and the "words gained" row disagree about the same word, which is exactly
/// the class of bug the shared projection exists to prevent.
///
/// Note what it does NOT depend on: `now`. Stability is a property of the
/// memory model that moves only when an event arrives, unlike retrievability,
/// which decays continuously. That is what makes maturity a step function with
/// edges at events — and therefore something the fold can timestamp at all.
pub fn is_mature(cards: &LemmaCards) -> bool {
    let senses = cards.presentable_senses(SENSE_CAP);
    !senses.is_empty()
        && senses
            .iter()
            .all(|(_, s)| s.stability >= MATURE_STABILITY_DAYS)
}

/// One word's review standing, independent of session selection.
///
/// The three FSRS quantities all describe the **governing sense** — the one
/// with the lowest stability, which is the sense that decides whether the word
/// counts as known ([`known_lemmas`]) and the one holding it back. Reporting
/// each from a different sense (weakest stability, weakest retrievability,
/// hardest difficulty) would produce a row describing no card that exists.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordStanding {
    /// Legacy score, retained for compatibility. Not the ranking key.
    pub urgency: f64,
    /// Expected comprehension gained by reviewing this word now (SV-45) —
    /// what both the session and the word list rank on.
    pub comprehension_gain: f64,
    /// Governing sense's stability in days — how long the memory holds. This
    /// is the quantity [`MATURE_STABILITY_DAYS`] is compared against.
    pub stability: f64,
    /// Governing sense's difficulty, 1 (easy) – 10 (hard). Intrinsic to the
    /// item and your history with it; it does not decay.
    pub difficulty: f64,
    /// Governing sense's retrievability — probability of recall right now.
    pub retrievability: f64,
    /// EARLIEST instant any sense hits [`DESIRED_RETENTION`] — "when does this
    /// word next need attention", so it takes the min across senses rather
    /// than following the governing sense. Already past for a word in the
    /// backlog.
    pub due_at_ms: i64,
}

/// Every reviewable word's urgency and due instant, unranked and unshuffled.
///
/// What a word list needs and [`assemble_session`] deliberately won't give:
/// that returns only the chosen top-N, with near-ties shuffled so they rotate
/// between sessions. This runs the SAME urgency math over every candidate — by
/// calling `assemble_session` with an unbounded size, the door
/// [`urgency_histogram`] already uses — so a list and a session can never
/// disagree about which word is more urgent.
pub fn word_standings(
    deck: &Deck,
    direction: Direction,
    now_ms: i64,
    throughput_per_day: f64,
    scoring: &SessionScoring,
    exclude_lemma: impl Fn(&str) -> bool,
) -> HashMap<String, WordStanding> {
    let all = assemble_session(
        deck,
        direction,
        usize::MAX,
        now_ms,
        throughput_per_day,
        0,
        0.0,
        scoring,
        exclude_lemma,
    );
    let mut out: HashMap<String, WordStanding> = all
        .into_iter()
        .map(|card| {
            // Urgency is the only field `SessionCard` carries that the deck
            // cannot cheaply re-derive; the FSRS trio comes from the pass
            // below, which has the `PairState`s themselves.
            (
                card.lemma,
                WordStanding {
                    urgency: card.urgency,
                    comprehension_gain: card.comprehension_gain,
                    stability: 0.0,
                    difficulty: 0.0,
                    retrievability: 0.0,
                    due_at_ms: 0,
                },
            )
        })
        .collect();

    // Second pass over the deck: `SessionSense` exposes retrievability but not
    // the stability and difficulty behind it. Only lemmas already in `out` are
    // touched, so the exclusion filter above still governs membership.
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != direction {
            continue;
        }
        let Some(standing) = out.get_mut(lemma) else {
            continue;
        };
        let senses = cards.presentable_senses(SENSE_CAP);
        // The governing sense: lowest stability. It decides `known_lemmas`, so
        // reporting the trio from it keeps the list's numbers and the list's
        // bucket telling one story.
        let Some((_, weakest)) = senses.iter().min_by(|a, b| {
            a.1.stability
                .partial_cmp(&b.1.stability)
                .unwrap_or(std::cmp::Ordering::Equal)
        }) else {
            continue;
        };
        standing.stability = weakest.stability;
        standing.difficulty = weakest.difficulty;
        standing.retrievability = retrievability(weakest, now_ms);
        // Due is the EARLIEST across senses — "when does this word next need
        // attention" — which need not be the governing sense's, since senses
        // decay from different anchors.
        if let Some(due) =
            senses.iter().map(|(_, state)| due_at_ms(state)).min()
        {
            standing.due_at_ms = due;
        }
    }
    out
}

/// Urgency histogram over words of one direction — the SV-22 Review-page
/// distribution graph's raw bins.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UrgencyBin {
    /// Bin edges on a FIXED [0, 1] axis of **recall deficit**
    /// (`1 - retrievability` of the word's weakest sense): 0 = just reviewed,
    /// 1 = fully forgotten. Not raw urgency — see `urgency_histogram`.
    pub bin_min: f64,
    pub bin_max: f64,
    pub count: u64,
}

pub fn urgency_histogram(
    deck: &Deck,
    direction: Direction,
    now_ms: i64,
    throughput_per_day: f64,
    bins: usize,
    scoring: &SessionScoring,
    exclude_lemma: impl Fn(&str) -> bool,
) -> (usize, Vec<UrgencyBin>) {
    let all = assemble_session(
        deck,
        direction,
        usize::MAX,
        now_ms,
        throughput_per_day,
        0,
        // The histogram describes the whole backlog, not a sitting: an
        // exploration slice would silently drop 10% of the deck from it.
        0.0,
        scoring,
        exclude_lemma,
    );
    let backlog = all
        .iter()
        .filter(|c| {
            c.senses
                .iter()
                .any(|s| s.retrievability < DESIRED_RETENTION)
        })
        .count();
    if bins == 0 {
        return (backlog, Vec::new());
    }

    // Bins are FIXED over [0, 1] and always all emitted, including empty ones.
    //
    // They used to span the observed `[min, max]` of raw urgency, which made
    // the axis rescale on every load: the curve always filled the width, so
    // reviewing could never be seen to move it. A person reviewing words wants
    // to watch the mass slide left, and a self-normalizing axis can't show
    // that — it is the one thing it structurally cannot show.
    //
    // The x quantity is therefore RECALL DEFICIT, `1 - retrievability` of the
    // weakest sense, not raw urgency. Urgency is a difference of expected
    // stabilities measured in DAYS: unbounded above, and scaling with how
    // mature a card is, so a single overdue mature word would squash every
    // other word into the first bin of any fixed scale. Deficit is bounded by
    // construction, needs no arbitrary ceiling, and moves the right way — a
    // reviewed word jumps to retrievability ~1, i.e. deficit ~0, i.e. hard
    // left.
    //
    // It also agrees with the backlog rule directly above: a word is in the
    // backlog exactly when some sense sits below DESIRED_RETENTION, which is
    // deficit > 0.1 — the right nine tenths of the axis.
    let mut counts = vec![0u64; bins];
    for c in &all {
        let weakest = c
            .senses
            .iter()
            .map(|s| s.retrievability)
            .fold(f64::INFINITY, f64::min);
        if !weakest.is_finite() {
            continue;
        }
        let deficit = (1.0 - weakest).clamp(0.0, 1.0);
        // `min` keeps deficit == 1.0 inside the last bin rather than off the
        // end.
        let idx = ((deficit * bins as f64) as usize).min(bins - 1);
        counts[idx] += 1;
    }

    let width = 1.0 / bins as f64;
    let out = counts
        .into_iter()
        .enumerate()
        .map(|(i, count)| UrgencyBin {
            bin_min: i as f64 * width,
            bin_max: (i + 1) as f64 * width,
            count,
        })
        .collect();
    (backlog, out)
}

/// ES proper-noun heuristic: predominantly uppercase-initial surfaces
/// mid-corpus ⇒ likely a name (the analyzer can't tag it). JA is unaffected
/// (no case). Applied by the cloud at assembly time.
pub fn is_probable_proper_noun(deck: &Deck, lemma: &str) -> bool {
    match deck.surface_case.get(lemma) {
        Some((upper, total)) if *total > 0 => {
            (*upper as f64 / *total as f64) > 0.8
        }
        _ => false,
    }
}
