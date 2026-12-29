use super::{
    retrievability, urgency, Deck, Direction, GainScorer, SessionScoring,
    DAY_MS, DESIRED_RETENTION, SENSE_CAP,
};

/// One selected session card.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCard {
    pub lemma: String,
    pub direction: Direction,
    /// Legacy score, retained unchanged for wire compatibility. **No longer
    /// the ranking key** — see `comprehension_gain`.
    pub urgency: f64,
    /// Expected comprehension gained by reviewing this card now (SV-45). This
    /// is what the session is ordered by.
    pub comprehension_gain: f64,
    pub senses: Vec<SessionSense>,
    /// This card was drawn by the **exploration slice**, not by urgency.
    ///
    /// See [`EXPLORATION_SHARE`]. The flag exists so the rating can be
    /// identified later as part of an unbiased sample — every other rating in
    /// the log was chosen by the scheduler's own beliefs, which makes the log
    /// useless for checking whether those beliefs are right.
    pub exploration: bool,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSense {
    pub sense_key: String,
    /// The label to show — the stored one; empty for UNKNOWN_SENSE (the
    /// caller generates a fallback gloss and marks `generated`).
    pub gloss: String,
    /// Legacy score, retained for compatibility. Not the ranking key.
    pub urgency: f64,
    /// Expected comprehension gained by reviewing this sense now (SV-45).
    pub comprehension_gain: f64,
    pub retrievability: f64,
}

/// Deterministic xorshift64* — enough randomness for vicinity sampling
/// without pulling a rand dependency into savi-core.
/// Fraction of each session drawn uniformly at random instead of by urgency.
///
/// **Why a scheduler deliberately makes itself slightly worse.** Every rating
/// in the log was produced by a card the scheduler chose, using urgency
/// computed from the very memory state we want to check. That is a closed
/// loop: if the model wrongly believes a class of words is known, it stops
/// asking about them, so it never collects the evidence that would prove it
/// wrong — and every future fit inherits the blind spot. More data does not
/// dissolve this; sampling bias does not shrink with n, it just gets tighter
/// error bars.
///
/// The fix is the standard one from bandit problems: spend a small, fixed
/// share of each session on exploration. These cards are drawn uniformly from
/// the whole reviewable vocabulary — including words the model is confident
/// about, which urgency ranking would never surface — giving an unbiased
/// subsample to validate against.
///
/// 10% costs very little (two cards in a twenty-card session) and is the only
/// data in the log that can honestly answer "is the model right?".
pub const EXPLORATION_SHARE: f64 = 0.10;

/// Is this lemma in today's exploration slice?
///
/// A pure function of the session seed (which already encodes user ⊕ epoch-day)
/// and the lemma. Rotates daily: a word withheld from urgency ranking today is
/// ~90% likely to be an ordinary candidate tomorrow, so nothing is permanently
/// excluded from proper scheduling.
///
/// FNV-1a rather than `DefaultHasher`, whose output is explicitly not stable
/// across Rust releases — the partition would reshuffle under a compiler
/// upgrade, which would be a silent behaviour change even though it is no
/// longer a correctness one.
///
/// **This decides selection only, never analysis.** Which ratings came from the
/// slice is READ FROM [`Selection`] on the stored event, not recomputed here.
/// An earlier design did recompute it — that made `EXPLORATION_SHARE` and this
/// function un-changeable without re-labelling history, and misattributed any
/// rating whose session straddled UTC midnight (assembled under one day's seed,
/// timestamped under the next). Recording the fact removed both problems.
pub fn is_exploration_pick(seed: u64, lemma: &str, share: f64) -> bool {
    let mut h = seed ^ 0xcbf2_9ce4_8422_2325;
    for b in lemma.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    (h % 10_000) < (share.clamp(0.0, 1.0) * 10_000.0) as u64
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0.max(1);
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
}

/// Assemble a review session for one direction.
///
/// - Word urgency = max over its presentable senses' pair urgencies.
/// - Backlog = words whose weakest sense is below [`DESIRED_RETENTION`].
/// - `t_alt` = now + backlog/(throughput·2) days.
/// - Selection: top-`size` by urgency, but words within the *vicinity band*
///   of the cut (±5% of the boundary urgency) are shuffled with `seed` so
///   near-ties rotate between sessions instead of starving.
/// - `exclude_lemma` hooks language-specific filters (ES proper-noun
///   capitalization heuristic; grammar words never enter — the lemmatizer
///   already dropped them).
pub fn assemble_session(
    deck: &Deck,
    direction: Direction,
    size: usize,
    now_ms: i64,
    throughput_per_day: f64,
    seed: u64,
    // `exploration_share`: fraction of the session drawn uniformly instead of
    // by urgency. Pass EXPLORATION_SHARE in production; 0.0 disables it, for
    // tests that assert on pure urgency ranking and for the SV-30 simulation,
    // which models a scheduler rather than instrumenting one.
    exploration_share: f64,
    // SV-45: what a word is worth to this learner, and how much passive
    // exposure it gets anyway. The ranking key comes from here; `urgency` is
    // still computed and reported, but no longer decides anything.
    scoring: &SessionScoring,
    exclude_lemma: impl Fn(&str) -> bool,
) -> Vec<SessionCard> {
    let scorer = GainScorer::new(now_ms, scoring);
    let mut backlog = 0usize;
    let mut candidates: Vec<SessionCard> = Vec::new();

    // First pass: backlog size (needed for t_alt before urgency ranking).
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != direction || exclude_lemma(lemma) {
            continue;
        }
        let senses = cards.presentable_senses(SENSE_CAP);
        if senses.is_empty() {
            continue;
        }
        if senses
            .iter()
            .any(|(_, s)| retrievability(s, now_ms) < DESIRED_RETENTION)
        {
            backlog += 1;
        }
    }

    let wait_days = backlog as f64 / (throughput_per_day.max(0.1) * 2.0);
    let t_alt_ms = now_ms + (wait_days * DAY_MS as f64) as i64;

    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != direction || exclude_lemma(lemma) {
            continue;
        }
        let senses = cards.presentable_senses(SENSE_CAP);
        if senses.is_empty() {
            continue;
        }
        let rate = scoring.values.rate(lemma);
        let sense_cards: Vec<SessionSense> = senses
            .iter()
            .map(|(key, state)| SessionSense {
                sense_key: key.to_string(),
                gloss: cards.labels.get(*key).cloned().unwrap_or_default(),
                urgency: urgency(state, now_ms, t_alt_ms),
                comprehension_gain: scorer.gain(state, rate),
                retrievability: retrievability(state, now_ms),
            })
            .collect();
        let word_urgency = sense_cards
            .iter()
            .map(|s| s.urgency)
            .fold(f64::NEG_INFINITY, f64::max);
        let word_gain = sense_cards
            .iter()
            .map(|s| s.comprehension_gain)
            .fold(f64::NEG_INFINITY, f64::max);
        candidates.push(SessionCard {
            lemma: lemma.clone(),
            direction,
            urgency: word_urgency,
            comprehension_gain: word_gain,
            senses: sense_cards,
            exploration: is_exploration_pick(seed, lemma, exploration_share),
        });
    }

    // Split off the exploration slice BEFORE ranking.
    //
    // Eligible lemmas are withheld from urgency selection entirely, which is
    // what makes membership decidable after the fact: a rating of an eligible
    // lemma on that day can only have come from the exploration quota, so the
    // analysis side needs nothing recorded beyond (user, day, lemma).
    let quota = ((size as f64) * exploration_share).round() as usize;
    let mut explore: Vec<SessionCard> = Vec::new();
    if quota > 0 {
        let (mut eligible, rest): (Vec<SessionCard>, Vec<SessionCard>) =
            candidates.into_iter().partition(|c| c.exploration);
        candidates = rest;
        // Uniform draw over the WHOLE reviewable vocabulary — deliberately
        // including words the model is confident about. Those are precisely
        // the ones urgency would never surface, and precisely the ones whose
        // outcomes tell us whether that confidence is earned.
        eligible.sort_by(|a, b| a.lemma.cmp(&b.lemma));
        let mut rng = Rng(seed ^ 0x5DEE_CE66_D9E4_1F03);
        for i in (1..eligible.len()).rev() {
            let j = (rng.next() % (i as u64 + 1)) as usize;
            eligible.swap(i, j);
        }
        eligible.truncate(quota);
        explore = eligible;
    } else {
        for c in candidates.iter_mut() {
            c.exploration = false;
        }
    }
    // Anki's due gate, applied to the ranked half ONLY — the exploration slice
    // was partitioned off above and keeps its full pool by design.
    //
    // A word is due when any presentable sense has decayed past
    // `DESIRED_RETENTION`; a word every sense of which is still above it is not
    // at risk, and showing it spends a slot to gain almost nothing.
    if scoring.require_due {
        candidates.retain(|c| {
            c.senses
                .iter()
                .any(|s| s.retrievability < DESIRED_RETENTION)
        });
    }

    // The urgency half fills what the exploration slice did not claim.
    let size = size.saturating_sub(explore.len());

    // Deterministic base order, then vicinity shuffle around the cut.
    candidates.sort_by(|a, b| {
        b.comprehension_gain
            .partial_cmp(&a.comprehension_gain)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.lemma.cmp(&b.lemma))
    });
    if candidates.len() > size && size > 0 {
        let boundary = candidates[size - 1].comprehension_gain;
        let band = boundary.abs() * 0.05;
        let lo_limit = boundary - band;
        let hi_limit = boundary + band;
        let band_start = candidates
            .iter()
            .position(|c| c.comprehension_gain <= hi_limit)
            .unwrap_or(0);
        let band_end = candidates
            .iter()
            .position(|c| c.comprehension_gain < lo_limit)
            .unwrap_or(candidates.len());
        if band_end > band_start + 1 {
            let mut rng = Rng(seed ^ 0x9E37_79B9_7F4A_7C15);
            let slice = &mut candidates[band_start..band_end];
            for i in (1..slice.len()).rev() {
                let j = (rng.next() % (i as u64 + 1)) as usize;
                slice.swap(i, j);
            }
        }
    }
    candidates.truncate(size);
    // Exploration cards ride at the end of the ranking rather than being
    // interleaved: the caller presents in order, and a low-urgency word
    // appearing mid-session would otherwise look like a ranking bug.
    candidates.extend(explore);
    candidates
}
