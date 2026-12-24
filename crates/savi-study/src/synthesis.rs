//! Shared read-only episode synthesis: diff an episode's transcript against the
//! bucket projections — "which words in this episode don't I know yet?"
//!
//! Synthesis is READ-ONLY by design. It emits no events: exposure (`heard`)
//! events come from actual playback (daemon receipt), and `mined` /
//! `flagged` / `marked_known` events come from the user acting on this
//! report in the UI. That separation keeps "what the episode contains"
//! distinct from "what the user actually heard."
//!
//! Noise policy (proper nouns, function words, …) is the analyzer's job —
//! see `analyzer::AnalyzedToken::is_reportable`. M1 known limitation:
//! orthographic variants (kana vs kanji spellings of one word) stay split
//! until JMdict canonical folding lands with the dictionary integration.

use std::collections::BTreeMap;

use savi_core::analyzer::Analyzer;
use savi_core::vocab::Bucket;
use std::collections::HashMap;

/// One lemma the user doesn't know yet, with enough context to render the
/// report row and to mine a card from a real line.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesisEntry {
    pub lemma: String,
    /// Analyzer reading (IPADIC: katakana yomi) from the first occurrence.
    pub reading: Option<String>,
    pub pos: String,
    /// Occurrences across the episode (reportable tokens only).
    pub occurrences: u64,
    /// Subtitle line indexes where the lemma appears, ascending, deduped.
    pub line_indexes: Vec<u32>,
    /// Bucket BEFORE this episode is studied: `None` = never seen.
    pub bucket: Option<Bucket>,
}

/// The episode report. `new` = never-seen or first-encounter lemmas
/// (Khalifa's "bucket"); `word_box` = seen-but-not-known. Known lemmas are
/// excluded by definition.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSynthesis {
    pub episode_id: String,
    pub lang: String,
    /// Total reportable tokens seen (for comprehension-ratio stats).
    pub reportable_tokens: u64,
    /// Of which already Known (the comprehension numerator).
    pub known_tokens: u64,
    pub new: Vec<SynthesisEntry>,
    pub word_box: Vec<SynthesisEntry>,
}

/// Diff episode lines against the caller's authoritative bucket projection.
///
/// `lines` are `(subtitle_index, text)` pairs in caller order.
pub fn synthesize_from_buckets(
    prior: &HashMap<String, Bucket>,
    analyzer: &dyn Analyzer,
    episode_id: &str,
    lines: &[(u32, String)],
) -> EpisodeSynthesis {
    struct Acc {
        reading: Option<String>,
        pos: String,
        occurrences: u64,
        line_indexes: Vec<u32>,
    }

    let lang = analyzer.lang();
    // BTreeMap for deterministic order before the recency-free sort below.
    let mut acc: BTreeMap<String, Acc> = BTreeMap::new();
    let mut reportable_tokens: u64 = 0;

    for (index, text) in lines {
        for token in analyzer.reportable_lemmas(text) {
            reportable_tokens += 1;
            let entry = acc.entry(token.lemma.clone()).or_insert(Acc {
                reading: token.reading.clone(),
                pos: token.pos.clone(),
                occurrences: 0,
                line_indexes: Vec::new(),
            });
            entry.occurrences += 1;
            if entry.line_indexes.last() != Some(index) {
                entry.line_indexes.push(*index);
            }
        }
    }

    let mut synthesis = EpisodeSynthesis {
        episode_id: episode_id.into(),
        lang: lang.into(),
        reportable_tokens,
        known_tokens: 0,
        new: Vec::new(),
        word_box: Vec::new(),
    };

    for (lemma, mut data) in acc {
        data.line_indexes.sort_unstable();
        data.line_indexes.dedup();
        let bucket = prior.get(&lemma).copied();
        let entry = SynthesisEntry {
            lemma,
            reading: data.reading,
            pos: data.pos,
            occurrences: data.occurrences,
            line_indexes: data.line_indexes,
            bucket,
        };
        match bucket {
            Some(Bucket::Known) => synthesis.known_tokens += entry.occurrences,
            Some(Bucket::WordBox) => synthesis.word_box.push(entry),
            // Never seen, or a lone first encounter: both belong in the
            // "new words in this episode" list.
            Some(Bucket::New) | None => synthesis.new.push(entry),
        }
    }

    // Most frequent first — the words the episode keeps using are the
    // words worth mining before re-listening.
    synthesis
        .new
        .sort_by_key(|e| std::cmp::Reverse(e.occurrences));
    synthesis
        .word_box
        .sort_by_key(|e| std::cmp::Reverse(e.occurrences));
    synthesis
}
