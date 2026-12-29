use super::{norm, Candidate, Evidence, HashSet};
use crate::{deck_cache::Projections, watch_selection::KnowledgeEntry};
use savi_core::{
    analyzer::{AnalyzedToken, Analyzer},
    event::now_ms,
    review::{self, Direction},
    subtitle::SubtitleLine,
    vocab::Bucket,
};
use std::collections::HashMap;

pub(super) struct ScanInput<'a> {
    pub analyzer: &'a dyn Analyzer,
    pub lines: &'a [SubtitleLine],
    pub projections: &'a Projections,
    pub entries: &'a [KnowledgeEntry],
    pub mature: &'a HashSet<String>,
    pub baseline: &'a str,
    pub day: i64,
    pub excluded: &'a HashSet<String>,
    pub coverage: &'a [i64],
    pub hovered: &'a HashSet<i64>,
    pub untimed_hovers: &'a HashSet<String>,
}

pub(super) struct Scan {
    pub token_lines: Vec<Vec<AnalyzedToken>>,
    pub candidates: Vec<Candidate>,
    pub evidence: Vec<Evidence>,
}

pub(super) fn scan(input: ScanInput<'_>) -> Scan {
    let ScanInput {
        analyzer,
        lines,
        projections,
        entries,
        mature,
        baseline,
        day,
        excluded,
        coverage,
        hovered,
        untimed_hovers,
    } = input;
    let token_lines: Vec<_> =
        lines.iter().map(|l| analyzer.analyze(&l.text)).collect();
    let mut counts = HashMap::<String, usize>::new();
    for tokens in &token_lines {
        for t in tokens.iter().filter(|t| t.is_reportable()) {
            *counts.entry(t.lemma.clone()).or_default() += 1;
        }
    }
    let mut candidates = HashMap::<String, Candidate>::new();
    let mut all_evidence = HashMap::<String, Evidence>::new();
    for (index, tokens) in token_lines.iter().enumerate() {
        for t in tokens.iter().filter(|t| t.is_reportable()) {
            let agg = projections.aggs.get(&t.lemma);
            let cards = projections
                .deck
                .cards
                .get(&(t.lemma.clone(), Direction::Comprehension));
            let reviews = cards
                .map(|c| c.senses.values().map(|v| v.reviews).sum())
                .unwrap_or(0);
            let matching: Vec<_> = entries
                .iter()
                .filter(|e| {
                    norm(&e.text) == norm(&t.lemma)
                        || norm(&e.text) == norm(&t.surface)
                })
                .collect();
            let known = matching
                .iter()
                .any(|e| e.reviewed && !e.suspended && e.interval_days >= 21)
                || agg.and_then(|a| a.bucket()) == Some(Bucket::Known)
                || (mature.contains(&t.lemma) && reviews > 0);
            let prior = agg
                .map(|a| a.exposure_days.iter().filter(|d| **d < day).count())
                .unwrap_or(0);
            let evidence = Evidence {
                lemma: t.lemma.clone(),
                surface: t.surface.clone(),
                status: if known {
                    "known"
                } else if reviews > 0 || !matching.is_empty() {
                    "studied"
                } else if prior > 0 {
                    "encountered"
                } else if baseline == "recorded_history_complete" {
                    "new_to_baseline"
                } else {
                    "no_evidence"
                }
                .into(),
                recall: cards.filter(|_| reviews > 0).map(|_| {
                    review::recall_probability(
                        &projections.deck,
                        &t.lemma,
                        now_ms(),
                    )
                }),
                reviews,
                prior_exposure_days: prior,
            };
            all_evidence
                .entry(t.lemma.clone())
                .or_insert(evidence.clone());
            if known
                || excluded.contains(&norm(&t.lemma))
                || excluded.contains(&norm(&t.surface))
                || coverage.binary_search(&lines[index].start_ms).is_err()
                || hovered.contains(&lines[index].start_ms)
                || untimed_hovers.contains(&norm(&lines[index].text))
            {
                continue;
            }
            let c = candidates.entry(t.lemma.clone()).or_insert_with(|| {
                Candidate {
                    lemma: t.lemma.clone(),
                    surface: t.surface.clone(),
                    line_indices: vec![],
                    episode_count: *counts.get(&t.lemma).unwrap_or(&0),
                    evidence,
                    frequency: crate::target_dictionary::frequency_evidence(
                        &t.lemma,
                    ),
                }
            });
            if !c.line_indices.contains(&index) {
                c.line_indices.push(index);
            }
        }
    }
    let mut candidates: Vec<_> = candidates.into_values().collect();
    candidates.sort_by(|a, b| a.lemma.cmp(&b.lemma));
    let mut evidence: Vec<_> = all_evidence.into_values().collect();
    evidence.sort_by(|a, b| a.lemma.cmp(&b.lemma));
    Scan {
        token_lines,
        candidates,
        evidence,
    }
}
