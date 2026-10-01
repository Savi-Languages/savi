//! Word-level evidence events and bucket projections.
//!
//! Like `LearningEvent`, `WordEvent`s are append-only with client-generated
//! UUIDs. Buckets are never stored — they are COMPUTED from the event log,
//! so two users' devices converge without sync conflicts.
//!
//! Bucket semantics (design doc: docs/immersion-loop-design.md):
//! - `New` ("bucket"): exactly one exposure, no explicit evidence yet
//! - `WordBox`: seen-but-not-known — 2+ exposures, or explicit
//!   flagged/mined, or young/suspended Anki evidence
//! - `Known`: invisible to reports — mature Anki seed or one-tap
//!   marked-known
//!
//! Precedence: the LATEST explicit evidence wins. Known-evidence shields a
//! lemma from exposure counting; a LATER flagged/mined re-demotes it.

use std::collections::{BTreeSet, HashMap};

use crate::encounter::{LearningAction, TokenEncounter};
use crate::event::now_ms;

/// Anki interval (days) at or above which a card counts as known.
pub const MATURE_INTERVAL_DAYS: i64 = 21;

/// A word-box lemma heard on at least this many DISTINCT days becomes a
/// graduation candidate (M3). Candidacy only surfaces a one-tap confirm in
/// the UI — nothing graduates automatically; `marked_known` stays the only
/// non-Anki path into Known.
pub const GRADUATION_EXPOSURE_DAYS: u64 = 5;

/// Canonical kind strings are snake_case in JSON, SQLite, and the TS mirror.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum WordEventKind {
    /// Exposure: the lemma played in a line the user actually heard.
    Heard,
    /// Exposure: reserved for a future reading surface; nothing emits it yet.
    Read,
    /// Explicit not-known: the user mined this lemma to a card.
    Mined,
    /// Explicit not-known: the user flagged a line containing this lemma.
    Flagged,
    /// Evidence imported from the user's Anki collection (see `interval_days`).
    AnkiSeed,
    /// Explicit known: one-tap "I know this" dismiss in the synthesis report.
    MarkedKnown,
}

impl WordEventKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            WordEventKind::Heard => "heard",
            WordEventKind::Read => "read",
            WordEventKind::Mined => "mined",
            WordEventKind::Flagged => "flagged",
            WordEventKind::AnkiSeed => "anki_seed",
            WordEventKind::MarkedKnown => "marked_known",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "heard" => WordEventKind::Heard,
            "read" => WordEventKind::Read,
            "mined" => WordEventKind::Mined,
            "flagged" => WordEventKind::Flagged,
            "anki_seed" => WordEventKind::AnkiSeed,
            "marked_known" => WordEventKind::MarkedKnown,
            _ => return None,
        })
    }
}

/// Append-only, immutable word-level evidence. Corrections are new events.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordEvent {
    pub id: String,
    pub kind: WordEventKind,
    /// BCP-47-ish language code, e.g. "ja", "es".
    pub lang: String,
    /// Dictionary form produced by the per-language analyzer.
    pub lemma: String,
    /// Analyzer POS tag, kept for the synthesis noise policy and debugging.
    pub pos: Option<String>,
    /// Provenance, e.g. "episode:<id>:line:<n>" or "anki:<deck>".
    pub source: Option<String>,
    /// Anki card interval in days; only meaningful for `AnkiSeed` events.
    /// `None` or `< MATURE_INTERVAL_DAYS` means learning/suspended → word box.
    pub interval_days: Option<i64>,
    /// When the evidence happened (playback time, import time).
    pub occurred_at_ms: i64,
    pub created_at_ms: i64,
}

impl WordEvent {
    fn base(kind: WordEventKind, lang: &str, lemma: &str) -> Self {
        let now = now_ms();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            kind,
            lang: lang.into(),
            lemma: lemma.into(),
            pos: None,
            source: None,
            interval_days: None,
            occurred_at_ms: now,
            created_at_ms: now,
        }
    }

    pub fn heard(lang: &str, lemma: &str, source: Option<String>) -> Self {
        let mut ev = Self::base(WordEventKind::Heard, lang, lemma);
        ev.source = source;
        ev
    }

    pub fn mined(lang: &str, lemma: &str, source: Option<String>) -> Self {
        let mut ev = Self::base(WordEventKind::Mined, lang, lemma);
        ev.source = source;
        ev
    }

    pub fn flagged(lang: &str, lemma: &str, source: Option<String>) -> Self {
        let mut ev = Self::base(WordEventKind::Flagged, lang, lemma);
        ev.source = source;
        ev
    }

    pub fn anki_seed(
        lang: &str,
        lemma: &str,
        interval_days: i64,
        deck: &str,
    ) -> Self {
        let mut ev = Self::base(WordEventKind::AnkiSeed, lang, lemma);
        ev.interval_days = Some(interval_days);
        ev.source = Some(format!("anki:{deck}"));
        ev
    }

    pub fn marked_known(lang: &str, lemma: &str) -> Self {
        Self::base(WordEventKind::MarkedKnown, lang, lemma)
    }

    /// Known-evidence: mature Anki seed or explicit marked-known.
    pub fn is_known_evidence(&self) -> bool {
        match self.kind {
            WordEventKind::MarkedKnown => true,
            WordEventKind::AnkiSeed => {
                matches!(self.interval_days,
                     Some(d) if d >= MATURE_INTERVAL_DAYS)
            }
            _ => false,
        }
    }

    /// Box-evidence: explicit not-known (flag/mine) or young/suspended Anki.
    pub fn is_box_evidence(&self) -> bool {
        match self.kind {
            WordEventKind::Flagged | WordEventKind::Mined => true,
            WordEventKind::AnkiSeed => !self.is_known_evidence(),
            _ => false,
        }
    }

    /// Exposure: passive encounters that drive New → WordBox counting.
    pub fn is_exposure(&self) -> bool {
        matches!(self.kind, WordEventKind::Heard | WordEventKind::Read)
    }
}

/// Computed word state. `None` from a projection means untracked.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum Bucket {
    /// First encounter — Khalifa's "bucket".
    New,
    /// Seen but not known — the "word box".
    WordBox,
    /// Invisible: never shown in reports.
    Known,
}

/// Pure projection rule over per-lemma aggregates. The store computes the
/// aggregates in SQL and delegates the decision here so the rule is testable
/// without a database and reusable by the report query.
///
/// - `latest_known_at_ms` / `latest_box_at_ms`: max `occurred_at_ms` of
///   known-/box-evidence for the lemma, if any.
/// - `exposures`: count of exposure events.
pub fn classify(
    latest_known_at_ms: Option<i64>,
    latest_box_at_ms: Option<i64>,
    exposures: u64,
) -> Option<Bucket> {
    match (latest_known_at_ms, latest_box_at_ms) {
        // Latest explicit evidence wins; ties go to Known (the user's last
        // deliberate signal is at the same instant — be generous).
        (Some(k), Some(b)) => Some(if k >= b {
            Bucket::Known
        } else {
            Bucket::WordBox
        }),
        (Some(_), None) => Some(Bucket::Known),
        (None, Some(_)) => Some(Bucket::WordBox),
        (None, None) => match exposures {
            0 => None,
            1 => Some(Bucket::New),
            _ => Some(Bucket::WordBox),
        },
    }
}

/// One row in the synthesis report.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LemmaSummary {
    pub lemma: String,
    pub exposures: u64,
    /// Distinct days with exposure events — the "spaced" in spaced
    /// exposures. Same-day repeats count once.
    pub exposure_days: u64,
    pub last_seen_ms: i64,
    /// Word-box only: heard on ≥ GRADUATION_EXPOSURE_DAYS distinct days —
    /// show the one-tap graduate confirm.
    pub graduation_candidate: bool,
}

/// Bucket + word-box lemmas for a language. Known is excluded by definition.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketReport {
    pub new: Vec<LemmaSummary>,
    pub word_box: Vec<LemmaSummary>,
}

/// One epoch day in milliseconds (UTC), for distinct-day counting.
const DAY_MS: i64 = 86_400_000;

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
fn aggregate(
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

/// Pure Level-2 projection over the source event streams: lemmatize surface
/// [`TokenEncounter`]s, fold in deliberate [`LearningAction`]s, and partition
/// lemmas into the New / WordBox report for one language. Known lemmas are
/// excluded by definition. The daemon and the cloud each fetch raw events
/// from their own store (SQLite / Postgres) and call exactly this code, so
/// their reports cannot diverge.
pub fn report_over(
    lang: &str,
    encounters: &[TokenEncounter],
    actions: &[LearningAction],
    lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
) -> BucketReport {
    report_from_aggs(&aggregate(lang, encounters, actions, lemmatize))
}

/// [`report_over`] over aggregates the caller already holds — the SV-26 cached
/// path. `report_over` delegates here, so there is one implementation of the
/// bucket rules, not two that drift.
pub fn report_from_aggs(aggs: &HashMap<String, LemmaAgg>) -> BucketReport {
    let mut report = BucketReport {
        new: Vec::new(),
        word_box: Vec::new(),
    };
    for (lemma, agg) in aggs {
        let lemma = lemma.clone();
        let bucket =
            classify(agg.latest_known_at, agg.latest_box_at, agg.exposures);
        let exposure_days = agg.exposure_days.len() as u64;
        let summary = LemmaSummary {
            lemma,
            exposures: agg.exposures,
            exposure_days,
            last_seen_ms: agg.last_seen_ms,
            graduation_candidate: bucket == Some(Bucket::WordBox)
                && exposure_days >= GRADUATION_EXPOSURE_DAYS,
        };
        match bucket {
            Some(Bucket::New) => report.new.push(summary),
            Some(Bucket::WordBox) => report.word_box.push(summary),
            Some(Bucket::Known) | None => {}
        }
    }

    // Recency-sorted (last_seen DESC), with a lemma tie-break so the report is
    // deterministic despite the unordered HashMap aggregation.
    let by_recency = |a: &LemmaSummary, b: &LemmaSummary| {
        b.last_seen_ms
            .cmp(&a.last_seen_ms)
            .then_with(|| a.lemma.cmp(&b.lemma))
    };
    report.new.sort_by(by_recency);
    report.word_box.sort_by(by_recency);
    report
}

/// One lemma's complete Level-2 standing — the row of a word list.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LemmaEntry {
    pub lemma: String,
    pub bucket: Bucket,
    pub exposures: u64,
    /// Distinct UTC days with an exposure — same-day repeats count once.
    pub exposure_days: u64,
    pub last_seen_ms: i64,
    /// When this lemma first appeared in the log — the instant it entered the
    /// vocabulary. `None` only if it has no timestamped evidence at all.
    pub first_seen_ms: Option<i64>,
}

/// Every tracked lemma with its bucket AND its exposure history.
///
/// The union of what [`report_over`] and [`buckets_over`] each give half of:
/// the report carries exposure counts but drops Known by design, while the
/// bucket map keeps Known but carries nothing else. A browsable word list
/// needs both at once, and re-deriving one from the other at the call site
/// would fold the bucket rules a third time — the thing `aggregate` exists to
/// prevent.
pub fn inventory_over(
    lang: &str,
    encounters: &[TokenEncounter],
    actions: &[LearningAction],
    lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
) -> Vec<LemmaEntry> {
    inventory_from_aggs(&aggregate(lang, encounters, actions, lemmatize))
}

/// [`inventory_over`] over aggregates the caller already holds (SV-26).
pub fn inventory_from_aggs(
    aggs: &HashMap<String, LemmaAgg>,
) -> Vec<LemmaEntry> {
    let mut out: Vec<LemmaEntry> = aggs
        .iter()
        .filter_map(|(lemma, agg)| {
            let bucket = classify(
                agg.latest_known_at,
                agg.latest_box_at,
                agg.exposures,
            )?;
            Some(LemmaEntry {
                lemma: lemma.clone(),
                bucket,
                exposures: agg.exposures,
                exposure_days: agg.exposure_days.len() as u64,
                last_seen_ms: agg.last_seen_ms,
                first_seen_ms: agg.first_seen_ms,
            })
        })
        .collect();
    // Deterministic despite the unordered HashMap aggregation — the caller
    // re-sorts, but a stable base order keeps paging from shuffling rows that
    // tie on the requested key.
    out.sort_by(|a, b| {
        b.last_seen_ms
            .cmp(&a.last_seen_ms)
            .then_with(|| a.lemma.cmp(&b.lemma))
    });
    out
}

/// Per-lemma bucket for every tracked lemma in a language — Known INCLUDED,
/// untracked lemmas simply absent. Episode synthesis needs the prior bucket of
/// each episode lemma (Known ones too, to count comprehension), which the
/// New/WordBox-only [`report_over`] cannot give.
pub fn buckets_over(
    lang: &str,
    encounters: &[TokenEncounter],
    actions: &[LearningAction],
    lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
) -> HashMap<String, Bucket> {
    buckets_from_aggs(&aggregate(lang, encounters, actions, lemmatize))
}

/// [`buckets_over`] over aggregates the caller already holds (SV-26).
pub fn buckets_from_aggs(
    aggs: &HashMap<String, LemmaAgg>,
) -> HashMap<String, Bucket> {
    aggs.iter()
        .filter_map(|(lemma, agg)| agg.bucket().map(|b| (lemma.clone(), b)))
        .collect()
}

/// Read seam for Level-2 projections: fetch a language's raw source streams.
/// The daemon's SQLite store and (later) the cloud's Postgres store both
/// implement this, so [`report`] runs unchanged over either — one projection
/// implementation, two backends.
pub trait EventLog {
    type Error;
    fn encounters(
        &self,
        lang: &str,
    ) -> Result<Vec<TokenEncounter>, Self::Error>;
    fn actions(&self, lang: &str) -> Result<Vec<LearningAction>, Self::Error>;
}

/// Convenience: fetch a language's events from any [`EventLog`] and project
/// them through [`report_over`]. `lemmatize` is the per-language analyzer step
/// the caller supplies (the cloud and the daemon pass the same savi-core
/// analyzer).
pub fn report<L: EventLog>(
    log: &L,
    lang: &str,
    lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
) -> Result<BucketReport, L::Error> {
    let encounters = log.encounters(lang)?;
    let actions = log.actions(lang)?;
    Ok(report_over(lang, &encounters, &actions, lemmatize))
}

/// Convenience: fetch a language's events from any [`EventLog`] and compute
/// the per-lemma bucket map (Known included) via [`buckets_over`].
pub fn buckets<L: EventLog>(
    log: &L,
    lang: &str,
    lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
) -> Result<HashMap<String, Bucket>, L::Error> {
    let encounters = log.encounters(lang)?;
    let actions = log.actions(lang)?;
    Ok(buckets_over(lang, &encounters, &actions, lemmatize))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kind_strings_round_trip() {
        for kind in [
            WordEventKind::Heard,
            WordEventKind::Read,
            WordEventKind::Mined,
            WordEventKind::Flagged,
            WordEventKind::AnkiSeed,
            WordEventKind::MarkedKnown,
        ] {
            assert_eq!(WordEventKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(WordEventKind::parse("nope"), None);
    }

    #[test]
    fn serde_kind_matches_db_strings() {
        // The JSON wire format and the SQLite column must use the same
        // canonical strings, or the TS mirror drifts from the DB.
        let ev = WordEvent::anki_seed("ja", "黙秘", 30, "Mining");
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.contains("\"anki_seed\""), "json was: {json}");
        assert!(json.contains("\"intervalDays\":30"), "json was: {json}");
    }

    #[test]
    fn evidence_classes_are_disjoint_per_event() {
        let mature =
            WordEvent::anki_seed("ja", "承認", MATURE_INTERVAL_DAYS, "Mining");
        assert!(mature.is_known_evidence() && !mature.is_box_evidence());

        let young = WordEvent::anki_seed(
            "ja",
            "承認",
            MATURE_INTERVAL_DAYS - 1,
            "Mining",
        );
        assert!(!young.is_known_evidence() && young.is_box_evidence());

        let heard = WordEvent::heard("ja", "承認", None);
        assert!(
            heard.is_exposure()
                && !heard.is_known_evidence()
                && !heard.is_box_evidence()
        );
    }

    #[test]
    fn classify_untracked_then_new_then_word_box() {
        assert_eq!(classify(None, None, 0), None);
        assert_eq!(classify(None, None, 1), Some(Bucket::New));
        assert_eq!(classify(None, None, 2), Some(Bucket::WordBox));
        assert_eq!(classify(None, None, 9), Some(Bucket::WordBox));
    }

    #[test]
    fn classify_explicit_evidence_beats_exposures() {
        // Known shields from any exposure count.
        assert_eq!(classify(Some(100), None, 50), Some(Bucket::Known));
        // Box evidence beats exposure counting too.
        assert_eq!(classify(None, Some(100), 1), Some(Bucket::WordBox));
    }

    #[test]
    fn classify_latest_explicit_evidence_wins() {
        // marked_known after a flag → Known.
        assert_eq!(classify(Some(200), Some(100), 0), Some(Bucket::Known));
        // a LATER flag re-demotes Known → WordBox.
        assert_eq!(classify(Some(100), Some(200), 0), Some(Bucket::WordBox));
        // tie goes to Known.
        assert_eq!(classify(Some(100), Some(100), 0), Some(Bucket::Known));
    }
}

#[cfg(test)]
mod report_over_tests {
    use super::*;
    use crate::encounter::{LearningAction, TokenEncounter};

    const DAY: i64 = DAY_MS;

    fn enc(lang: &str, surface: &str, at_ms: i64) -> TokenEncounter {
        let mut e = TokenEncounter::new(
            lang,
            surface,
            Some("episode:e1:line:1".into()),
        );
        e.occurred_at_ms = at_ms;
        e
    }

    /// Identity lemmatizer: surface IS the lemma. Keeps tests analyzer-free.
    fn identity(e: &TokenEncounter) -> Option<String> {
        Some(e.surface.clone())
    }

    #[test]
    fn first_exposure_new_second_word_box() {
        let r = report_over("ja", &[enc("ja", "黙秘", 1000)], &[], identity);
        assert_eq!(
            r.new.iter().map(|s| s.lemma.as_str()).collect::<Vec<_>>(),
            vec!["黙秘"]
        );
        assert!(r.word_box.is_empty());

        let encs = vec![enc("ja", "黙秘", 1000), enc("ja", "黙秘", 2000)];
        let r = report_over("ja", &encs, &[], identity);
        assert!(r.new.is_empty());
        assert_eq!(r.word_box.len(), 1);
        assert_eq!(r.word_box[0].exposures, 2);
    }

    #[test]
    fn lemmatizer_folds_surface_variants() {
        // 話す and 話した are different surfaces of one lemma → 2 exposures.
        let encs = vec![enc("ja", "話す", 1000), enc("ja", "話した", 2000)];
        let r = report_over("ja", &encs, &[], |_e| Some("話す".to_string()));
        assert!(r.new.is_empty());
        assert_eq!(r.word_box.len(), 1);
        assert_eq!(r.word_box[0].lemma, "話す");
        assert_eq!(r.word_box[0].exposures, 2);
    }

    #[test]
    fn lemmatizer_none_drops_noise() {
        let encs = vec![enc("ja", "。", 1000), enc("ja", "黙秘", 2000)];
        let r = report_over("ja", &encs, &[], |e| {
            (e.surface != "。").then(|| e.surface.clone())
        });
        assert_eq!(
            r.new.iter().map(|s| s.lemma.as_str()).collect::<Vec<_>>(),
            vec!["黙秘"]
        );
    }

    #[test]
    fn flagged_only_is_word_box_zero_exposures() {
        let mut a = LearningAction::flagged("ja", "黙秘", None);
        a.occurred_at_ms = 4000;
        let r = report_over("ja", &[], &[a], identity);
        assert_eq!(r.word_box.len(), 1);
        assert_eq!(r.word_box[0].exposures, 0);
        assert_eq!(r.word_box[0].last_seen_ms, 4000);
    }

    #[test]
    fn inventory_keeps_known_words_the_report_drops() {
        // The exact gap `inventory_over` exists to close: `report_over` gives
        // exposure history but hides Known; `buckets_over` keeps Known but
        // carries no history. A word list needs both at once.
        let encs = vec![
            enc("ja", "黙秘", 1000),
            enc("ja", "黙秘", 1000 + DAY),
            enc("ja", "取締役", 2000),
        ];
        let known = {
            let mut a = LearningAction::marked_known("ja", "取締役");
            a.occurred_at_ms = 3000;
            a
        };

        let report = report_over("ja", &encs, &[known.clone()], identity);
        assert!(
            !report
                .new
                .iter()
                .chain(&report.word_box)
                .any(|s| s.lemma == "取締役"),
            "report_over hides Known by design"
        );

        let inv = inventory_over("ja", &encs, &[known], identity);
        let by_lemma: std::collections::HashMap<_, _> =
            inv.iter().map(|e| (e.lemma.as_str(), e)).collect();

        let toriShimariyaku = by_lemma["取締役"];
        assert_eq!(
            toriShimariyaku.bucket,
            Bucket::Known,
            "Known is present here"
        );
        assert_eq!(
            toriShimariyaku.exposures, 1,
            "…with its exposure history intact"
        );

        let mokuhi = by_lemma["黙秘"];
        assert_eq!(mokuhi.bucket, Bucket::WordBox);
        assert_eq!(mokuhi.exposures, 2);
        assert_eq!(mokuhi.exposure_days, 2, "two distinct UTC days");
        assert_eq!(mokuhi.last_seen_ms, 1000 + DAY);

        // Untracked lemmas are absent, exactly as in `buckets_over`.
        assert!(!by_lemma.contains_key("存在しない"));
    }

    #[test]
    fn inventory_order_is_deterministic_across_runs() {
        // Paging depends on it: the same request must not shuffle rows that
        // tie on the sort key, and `aggregate` returns an unordered HashMap.
        let encs: Vec<_> = (0..40)
            .map(|i| enc("ja", &format!("語{i}"), 5_000))
            .collect();
        let a = inventory_over("ja", &encs, &[], identity);
        let b = inventory_over("ja", &encs, &[], identity);
        assert_eq!(a, b);
        assert_eq!(a.len(), 40);
    }

    #[test]
    fn marked_known_excluded_and_later_flag_redemotes() {
        let flag = |at: i64| {
            let mut a = LearningAction::flagged("ja", "取締役", None);
            a.occurred_at_ms = at;
            a
        };
        let known = |at: i64| {
            let mut a = LearningAction::marked_known("ja", "取締役");
            a.occurred_at_ms = at;
            a
        };
        // Known after flag → excluded entirely.
        let r = report_over("ja", &[], &[flag(1000), known(2000)], identity);
        assert!(r.new.is_empty() && r.word_box.is_empty());
        // A later flag re-demotes → WordBox.
        let r = report_over(
            "ja",
            &[],
            &[flag(1000), known(2000), flag(3000)],
            identity,
        );
        assert_eq!(r.word_box.len(), 1);
    }

    #[test]
    fn mature_anki_known_young_word_box() {
        let seed = |lemma: &str, days: i64| {
            let mut a = LearningAction::anki_seed("ja", lemma, days, "Mining");
            a.occurred_at_ms = 1000;
            a
        };
        let actions = vec![
            seed("承認", MATURE_INTERVAL_DAYS), // mature → Known (excluded)
            seed("弊社", MATURE_INTERVAL_DAYS - 1), // young  → WordBox
        ];
        let r = report_over("ja", &[], &actions, identity);
        assert_eq!(
            r.word_box
                .iter()
                .map(|s| s.lemma.as_str())
                .collect::<Vec<_>>(),
            vec!["弊社"]
        );
    }

    #[test]
    fn language_scoped_and_recency_sorted() {
        let encs = vec![
            enc("ja", "黙秘", 1000),
            enc("es", "sospechoso", 9000),
            enc("ja", "弊社", 8000),
        ];
        let r = report_over("ja", &encs, &[], identity);
        assert_eq!(
            r.new.iter().map(|s| s.lemma.as_str()).collect::<Vec<_>>(),
            vec!["弊社", "黙秘"]
        );
        assert!(r.word_box.is_empty());
    }

    #[test]
    fn distinct_day_graduation_candidacy() {
        let encs: Vec<_> = (0..GRADUATION_EXPOSURE_DAYS as i64)
            .map(|d| enc("ja", "黙秘", d * DAY + 3_600_000))
            .collect();
        let r = report_over("ja", &encs, &[], identity);
        assert_eq!(r.word_box.len(), 1);
        assert_eq!(r.word_box[0].exposure_days, GRADUATION_EXPOSURE_DAYS);
        assert!(r.word_box[0].graduation_candidate);

        // Same-day repeats count one day → no candidacy.
        let encs: Vec<_> =
            (0..6).map(|h| enc("ja", "容疑者", h * 3_600_000)).collect();
        let r = report_over("ja", &encs, &[], identity);
        assert_eq!(r.word_box[0].exposures, 6);
        assert_eq!(r.word_box[0].exposure_days, 1);
        assert!(!r.word_box[0].graduation_candidate);
    }
}
