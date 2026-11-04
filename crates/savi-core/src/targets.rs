//! Deterministic episode vocabulary profiles and learner-specific attention
//! scores. Profiles contain public-provider cues only; callers own provenance
//! and caching.
use crate::{
    analyzer::Analyzer,
    review::{self, Deck},
    subtitle::{scrub_cc, SubtitleLine},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const PROFILE_VERSION: &str = "targets-profile-1";
pub const SCORER_VERSION: &str = "targets-score-3";
pub const CANDIDATE_LIMIT: usize = 40;
pub const TARGET_LIMIT: usize = 12;
pub const SEASON_DECAY: f64 = 0.7;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileLemma {
    pub lemma: String,
    pub reading: Option<String>,
    pub pos: String,
    pub count: u32,
    pub first_at_ms: i64,
    pub first_cue_index: usize,
    pub example_cue: String,
    pub mid_cue_count: u32,
    pub mid_cue_upper: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeProfile {
    pub lang: String,
    pub analyzer_version: String,
    pub lemmas: Vec<ProfileLemma>,
}

pub fn build_profile(
    analyzer: &dyn Analyzer,
    lines: &[SubtitleLine],
) -> EpisodeProfile {
    let mut lemmas: BTreeMap<String, (usize, ProfileLemma)> = BTreeMap::new();
    for line in lines {
        let dialogue = scrub_cc(&line.text);
        for (position, token) in
            analyzer.analyze(&dialogue).into_iter().enumerate()
        {
            if !token.is_reportable() {
                continue;
            }
            let Some(example) = cue_excerpt(&dialogue, &token.surface) else {
                continue;
            };
            let cue_len = dialogue.chars().count();
            let (shortest, row) =
                lemmas.entry(token.lemma.clone()).or_insert_with(|| {
                    (
                        cue_len,
                        ProfileLemma {
                            lemma: token.lemma,
                            reading: token.reading,
                            pos: token.pos,
                            count: 0,
                            first_at_ms: line.start_ms,
                            first_cue_index: line.index,
                            example_cue: example.clone(),
                            mid_cue_count: 0,
                            mid_cue_upper: 0,
                        },
                    )
                });
            row.count += 1;
            if line.start_ms < row.first_at_ms {
                row.first_at_ms = line.start_ms;
                row.first_cue_index = line.index;
            }
            if cue_len < *shortest {
                *shortest = cue_len;
                row.example_cue = example;
            }
            if position > 0 {
                row.mid_cue_count += 1;
                if token.surface.chars().next().is_some_and(char::is_uppercase)
                {
                    row.mid_cue_upper += 1;
                }
            }
        }
    }
    EpisodeProfile {
        lang: analyzer.lang().into(),
        analyzer_version: PROFILE_VERSION.into(),
        lemmas: lemmas.into_values().map(|(_, row)| row).collect(),
    }
}

/// Bound reference snippets around the actual surface, never at an arbitrary
/// prefix that could omit the word the model is supposed to explain.
fn cue_excerpt(text: &str, surface: &str) -> Option<String> {
    let byte = text.find(surface)?;
    let position = text[..byte].chars().count();
    let length = surface.chars().count();
    if length > 500 {
        return None;
    }
    let start = position.saturating_sub((500 - length).min(200));
    Some(text.chars().skip(start).take(500).collect())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetWord {
    pub lemma: String,
    pub reading: Option<String>,
    pub gloss: Option<String>,
    pub reason: String,
    pub count: u32,
    pub first_at_ms: i64,
    pub first_cue_index: usize,
    pub example_cue: String,
    pub band: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supersense: Option<String>,
    pub recall: f64,
    pub score: f64,
    pub episodes_away: u32,
}

/// `profiles` includes an episode distance, so future-only vocabulary can rank.
/// Known is supplied from the combined explicit-evidence + FSRS bucket
/// projection.
pub fn score_profiles(
    profiles: &[(u32, &EpisodeProfile)],
    deck: &Deck,
    known: &HashSet<String>,
    suppressed: &HashSet<String>,
    now_ms: i64,
    band_of: &dyn Fn(&str) -> Option<u32>,
    has_bands: bool,
) -> Vec<TargetWord> {
    let mut candidates: BTreeMap<String, TargetWord> = BTreeMap::new();
    for (distance, profile) in profiles {
        for row in &profile.lemmas {
            if known.contains(&row.lemma) || suppressed.contains(&row.lemma) {
                continue;
            }
            // German nouns are capitalized; the Latin-name heuristic is invalid
            // there.
            if profile.lang != "de"
                && (review::is_probable_proper_noun(deck, &row.lemma)
                    || (row.mid_cue_count >= 2
                        && row.mid_cue_upper as f64 / row.mid_cue_count as f64
                            >= 0.8))
            {
                continue;
            }
            let band = band_of(&row.lemma);
            let usefulness = if !has_bands {
                1.0
            } else {
                match band {
                    Some(1) => 1.0,
                    Some(2) => 0.9,
                    Some(3) => 0.8,
                    Some(4) => 0.7,
                    Some(5) => 0.6,
                    _ => 0.4,
                }
            };
            let recall = review::recall_probability(deck, &row.lemma, now_ms)
                .clamp(0.0, 1.0);
            let score = row.count as f64
                * (1.0 - recall)
                * usefulness
                * SEASON_DECAY.powi((*distance).min(1000) as i32);
            if !score.is_finite() || score <= 0.0 {
                continue;
            }
            let target =
                candidates.entry(row.lemma.clone()).or_insert_with(|| {
                    TargetWord {
                        lemma: row.lemma.clone(),
                        reading: row.reading.clone(),
                        gloss: None,
                        reason: String::new(),
                        count: 0,
                        first_at_ms: row.first_at_ms,
                        first_cue_index: row.first_cue_index,
                        example_cue: row.example_cue.clone(),
                        band,
                        supersense: None,
                        recall,
                        score: 0.0,
                        episodes_away: *distance,
                    }
                });
            target.count += row.count;
            target.score += score;
            if *distance < target.episodes_away {
                target.episodes_away = *distance;
                target.first_at_ms = row.first_at_ms;
                target.first_cue_index = row.first_cue_index;
                target.example_cue = row.example_cue.clone();
            }
        }
    }
    let mut ranked: Vec<_> = candidates.into_values().collect();
    for target in &mut ranked {
        target.reason = format!(
            "Appears {} times · estimated recall {}%",
            target.count,
            (target.recall * 100.0).round()
        );
    }
    ranked.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.lemma.cmp(&b.lemma))
    });
    ranked.truncate(CANDIDATE_LIMIT);
    ranked
}
