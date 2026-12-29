//! Word-level evidence events and bucket projections.
//!
//! Like `LearningEvent`, `WordEvent`s are append-only with client-generated
//! UUIDs. Buckets are never stored — they are COMPUTED from the event log,
//! so two users' devices converge without sync conflicts.
//!
//! Bucket semantics (design doc: docs/learning/immersion-loop-design.md):
//! - `New` ("bucket"): exactly one exposure, no explicit evidence yet
//! - `WordBox`: seen-but-not-known — 2+ exposures, or explicit
//!   flagged/mined, or young/suspended Anki evidence
//! - `Known`: invisible to reports — mature Anki seed or one-tap
//!   marked-known
//!
//! Precedence: the LATEST explicit evidence wins. Known-evidence shields a
//! lemma from exposure counting; a LATER flagged/mined re-demotes it.

mod aggregate;
mod events;

pub use aggregate::{aggregate_into, LemmaAgg};
pub use events::{WordEvent, WordEventKind, MATURE_INTERVAL_DAYS};

use aggregate::aggregate;
#[cfg(test)]
use aggregate::DAY_MS;

use std::collections::HashMap;

use crate::encounter::{LearningAction, TokenEncounter};

/// A word-box lemma heard on at least this many DISTINCT days becomes a
/// graduation candidate (M3). Candidacy only surfaces a one-tap confirm in
/// the UI — nothing graduates automatically; `marked_known` stays the only
/// non-Anki path into Known.
pub const GRADUATION_EXPOSURE_DAYS: u64 = 5;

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
        let bucket = agg.bucket();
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
            let bucket = agg.bucket()?;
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
mod tests;

#[cfg(test)]
mod report_over_tests;
