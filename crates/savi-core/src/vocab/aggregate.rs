use std::collections::{BTreeSet, HashMap};

use crate::encounter::{LearningAction, TokenEncounter};

use super::{classify, Bucket};

/// One epoch day in milliseconds (UTC), for distinct-day counting.
pub(super) const DAY_MS: i64 = 86_400_000;

/// Per-lemma accumulators every Level-2 bucket projection is derived from.
///
/// Public so a caller can HOLD them across reads (SV-26) and re-derive one
/// lemma's bucket on demand — `POST /v2/gloss` needs ~10 lemmas per subtitle
/// line, not a materialised map of the whole vocabulary.
#[derive(Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct LemmaAgg {
    /// Read-time Savi knowledge overlay. Never persisted into the event fold:
    /// confirmed baseline coverage is not a synthetic exposure or review.
    #[serde(skip)]
    pub knowledge_bucket: Option<Bucket>,
    /// Every field is `pub` so the projection can be persisted into real
    /// relational columns and rebuilt verbatim (savi-cloud `lemma_state`).
    /// Still written only by the fold — public here means "readable and
    /// reconstructible", not "mutable by anyone".
    pub exposures: u64,
    /// Distinct UTC days with an exposure. A SET, not a count: the count is
    /// what reads want (`exposure_days.len()`), but folding a new batch
    /// forward has to know whether a day is already present.
    pub exposure_days: BTreeSet<i64>,
    /// Earliest instant this lemma appears anywhere in the log — the moment it
    /// entered the vocabulary, which is what a "words gained" rate counts.
    /// `None` until the first event, so a lemma known only from an import with
    /// no timestamp doesn't claim to have been met at the epoch.
    pub first_seen_ms: Option<i64>,
    pub last_seen_ms: i64,
    pub latest_known_at: Option<i64>,
    pub latest_box_at: Option<i64>,
    /// The instant this lemma last ENTERED the bucket it is in now — the event
    /// at which [`classify`] began returning the current answer and has kept
    /// returning it since.
    ///
    /// This is what retires the prefix folds (SV-26). "Words gained since T"
    /// used to mean replaying the whole log at T and diffing two bucket maps —
    /// one full-history fetch per window, the single most expensive thing the
    /// Words tab did. With an entry instant it is a comparison: the lemma
    /// moved inside the window iff it entered its current bucket at or after
    /// T. That also generalises — ANY window, not just four hardcoded ones.
    ///
    /// Written only by the ordered replay in [`aggregate_into`], so it is the
    /// one field here that is NOT order-independent. `None` only for an
    /// untracked lemma (no bucket at all) or a projection restored from rows
    /// written before this field existed — never for a lemma with evidence,
    /// which is what `PROJECTION_VERSION` guarantees.
    pub bucket_since_ms: Option<i64>,
}

impl LemmaAgg {
    /// This lemma's bucket, by the one shared rule ([`classify`]). `None` when
    /// there is no evidence at all — an untracked lemma.
    pub fn bucket(&self) -> Option<Bucket> {
        self.knowledge_bucket.or_else(|| {
            classify(self.latest_known_at, self.latest_box_at, self.exposures)
        })
    }
}

/// Fold the two source streams into per-lemma aggregates for one language.
/// Shared by every Level-2 projection so the bucket rules are computed exactly
/// one way. `lemmatize` maps a surface encounter to its lemma, or `None` to
/// drop it (noise / no analyzer for the language). Because lemmas are derived
/// here and never stored, improving the analyzer re-derives them with no event
/// mutation.
pub(super) fn aggregate(
    lang: &str,
    encounters: &[TokenEncounter],
    actions: &[LearningAction],
    lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
) -> HashMap<String, LemmaAgg> {
    let mut aggs: HashMap<String, LemmaAgg> = HashMap::new();
    aggregate_into(&mut aggs, lang, encounters, actions, lemmatize);
    aggs
}

/// [`aggregate`], but ADDING to aggregates already built — the bucket half of
/// SV-26's delta fold.
///
/// **Ordering.** Every accumulator here except one is a max, a min, a count or
/// a set insert, so applying a batch late gives the same answer as replaying
/// everything. The exception is [`LemmaAgg::bucket_since_ms`], which is a
/// TRANSITION and therefore path-dependent exactly as `Deck::fold_more` is: it
/// records when `classify` changed its answer, which only means anything if
/// events reach it in time order.
///
/// So this replays the batch sorted by `occurred_at_ms` (cheap — the batch is
/// already near-sorted), and its callers must not hand it a batch that
/// predates what is already folded. `savi-cloud`'s delta path checks exactly
/// that before calling, for both streams.
pub fn aggregate_into(
    aggs: &mut HashMap<String, LemmaAgg>,
    lang: &str,
    encounters: &[TokenEncounter],
    actions: &[LearningAction],
    lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
) {
    enum Ev<'a> {
        /// An exposure, with the lemma already resolved.
        Enc(String),
        Act(&'a LearningAction),
    }
    let mut timeline: Vec<(i64, Ev)> = Vec::new();
    for e in encounters.iter().filter(|e| e.lang == lang) {
        let Some(lemma) = lemmatize(e) else { continue };
        timeline.push((e.occurred_at_ms, Ev::Enc(lemma)));
    }
    for a in actions.iter().filter(|a| {
        a.lang == lang && (a.is_known_evidence() || a.is_box_evidence())
    }) {
        timeline.push((a.occurred_at_ms, Ev::Act(a)));
    }
    // Stable, so same-instant events keep stream order — encounters before
    // actions, matching how they were pushed. Ties only matter for the
    // transition instant, and both readings name the same millisecond.
    timeline.sort_by_key(|(at, _)| *at);

    for (at, ev) in timeline {
        let agg = match &ev {
            Ev::Enc(lemma) => aggs.entry(lemma.clone()).or_default(),
            Ev::Act(a) => aggs.entry(a.lemma.clone()).or_default(),
        };
        let before = agg.bucket();
        match ev {
            Ev::Enc(_) => {
                agg.exposures += 1;
                agg.exposure_days.insert(at.div_euclid(DAY_MS));
            }
            Ev::Act(a) => {
                if a.is_known_evidence() {
                    let cur = agg.latest_known_at.unwrap_or(i64::MIN);
                    agg.latest_known_at = Some(cur.max(at));
                }
                if a.is_box_evidence() {
                    let cur = agg.latest_box_at.unwrap_or(i64::MIN);
                    agg.latest_box_at = Some(cur.max(at));
                }
            }
        }
        agg.last_seen_ms = agg.last_seen_ms.max(at);
        agg.first_seen_ms = Some(agg.first_seen_ms.unwrap_or(i64::MAX).min(at));
        // The transition, and only the transition. An event that leaves the
        // bucket where it was (a fifth exposure of a word already in the box)
        // is not an entry, and must not reset the clock — that is the whole
        // difference between "gained" and "still there", and the bug a
        // membership count makes.
        if agg.bucket() != before {
            agg.bucket_since_ms = Some(at);
        }
    }
}
