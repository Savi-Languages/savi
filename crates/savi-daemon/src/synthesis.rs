//! Episode synthesis: diff an episode's transcript against the bucket
//! projections — "which words in this episode don't I know yet?"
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

use savi_core::analyzer::Analyzer;
use savi_core::vocab::{buckets, EventLog};
pub use savi_study::synthesis::{EpisodeSynthesis, SynthesisEntry};

/// Use the local event log for the same episode report as cloud study.
pub fn synthesize<L: EventLog>(
    log: &L,
    analyzer: &dyn Analyzer,
    episode_id: &str,
    lines: &[(u32, String)],
) -> Result<EpisodeSynthesis, L::Error> {
    let prior = buckets(log, analyzer.lang(), |e| {
        analyzer
            .reportable_lemmas(&e.surface)
            .into_iter()
            .next()
            .map(|t| t.lemma)
    })?;

    Ok(savi_study::synthesis::synthesize_from_buckets(
        &prior, analyzer, episode_id, lines,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::EventStore;
    use savi_core::analyzer::AnalyzedToken;
    use savi_core::encounter::LearningAction;
    use savi_core::vocab::Bucket;

    /// Canned analyzer: whitespace-split tokens, lemma == surface, every
    /// token reportable except those prefixed "noise_". Lets the synthesis
    /// logic be tested without the `ja` feature.
    struct FakeAnalyzer;

    impl Analyzer for FakeAnalyzer {
        fn lang(&self) -> &'static str {
            "xx"
        }

        fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
            text.split_whitespace()
                .map(|w| AnalyzedToken {
                    surface: w.into(),
                    lemma: w.into(),
                    pos: if w.starts_with("noise_") {
                        "記号".into()
                    } else {
                        "名詞".into()
                    },
                    pos_sub: "一般".into(),
                    reading: Some(format!("yomi-{w}")),
                })
                .collect()
        }
    }

    fn lines(specs: &[(u32, &str)]) -> Vec<(u32, String)> {
        specs.iter().map(|(i, t)| (*i, t.to_string())).collect()
    }

    #[test]
    fn unseen_lemmas_land_in_new_with_counts_and_lines() {
        let store = EventStore::open_in_memory().unwrap();
        let report = synthesize(
            &store,
            &FakeAnalyzer,
            "e1",
            &lines(&[(1, "mokuhi taishobu"), (2, "mokuhi")]),
        )
        .unwrap();

        assert_eq!(report.word_box, vec![]);
        assert_eq!(report.new.len(), 2);
        // Most frequent first.
        assert_eq!(report.new[0].lemma, "mokuhi");
        assert_eq!(report.new[0].occurrences, 2);
        assert_eq!(report.new[0].line_indexes, vec![1, 2]);
        assert_eq!(report.new[0].bucket, None);
        assert_eq!(report.new[0].reading.as_deref(), Some("yomi-mokuhi"));
        assert_eq!(report.new[1].lemma, "taishobu");
        assert_eq!(report.new[1].occurrences, 1);
    }

    #[test]
    fn known_lemmas_are_excluded_but_counted_for_comprehension() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::marked_known("xx", "wakaru"))
            .unwrap();

        let report = synthesize(
            &store,
            &FakeAnalyzer,
            "e1",
            &lines(&[(1, "wakaru wakaru shiranai")]),
        )
        .unwrap();

        assert_eq!(report.reportable_tokens, 3);
        assert_eq!(report.known_tokens, 2);
        let lemmas: Vec<&str> =
            report.new.iter().map(|e| e.lemma.as_str()).collect();
        assert_eq!(lemmas, vec!["shiranai"]);
    }

    #[test]
    fn word_box_lemmas_partition_separately_with_prior_bucket() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::flagged("xx", "muzukashii", None))
            .unwrap();

        let report = synthesize(
            &store,
            &FakeAnalyzer,
            "e1",
            &lines(&[(3, "muzukashii atarashii")]),
        )
        .unwrap();

        assert_eq!(report.word_box.len(), 1);
        assert_eq!(report.word_box[0].lemma, "muzukashii");
        assert_eq!(report.word_box[0].bucket, Some(Bucket::WordBox));
        assert_eq!(report.new.len(), 1);
        assert_eq!(report.new[0].lemma, "atarashii");
    }

    #[test]
    fn noise_tokens_never_reach_the_report() {
        let store = EventStore::open_in_memory().unwrap();
        let report = synthesize(
            &store,
            &FakeAnalyzer,
            "e1",
            &lines(&[(1, "noise_wa kotoba noise_desu")]),
        )
        .unwrap();

        assert_eq!(report.reportable_tokens, 1);
        let lemmas: Vec<&str> =
            report.new.iter().map(|e| e.lemma.as_str()).collect();
        assert_eq!(lemmas, vec!["kotoba"]);
    }

    #[test]
    fn repeated_lemma_on_same_line_dedupes_line_index_not_count() {
        let store = EventStore::open_in_memory().unwrap();
        let report = synthesize(
            &store,
            &FakeAnalyzer,
            "e1",
            &lines(&[(7, "aru aru aru")]),
        )
        .unwrap();

        assert_eq!(report.new[0].occurrences, 3);
        assert_eq!(report.new[0].line_indexes, vec![7]);
    }
}

#[cfg(test)]
mod ja_tests {
    use super::*;
    use crate::store::EventStore;
    use savi_core::analyzer::JaAnalyzer;
    use savi_core::encounter::LearningAction;
    use savi_core::vocab::MATURE_INTERVAL_DAYS;

    #[test]
    fn japanese_episode_diff_end_to_end() {
        let store = EventStore::open_in_memory().unwrap();
        // 続ける is mature in Anki; 黙秘 was flagged once before.
        store
            .outbox(None)
            .insert_action(&LearningAction::anki_seed(
                "ja",
                "続ける",
                MATURE_INTERVAL_DAYS,
                "Mining",
            ))
            .unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::flagged("ja", "黙秘", None))
            .unwrap();

        let analyzer = JaAnalyzer::new().unwrap();
        let report = synthesize(
            &store,
            &analyzer,
            "drama-s1e1",
            &[
                (1, "容疑者は黙秘を続けています".to_string()),
                (2, "弊社の取締役会で承認されました".to_string()),
            ],
        )
        .unwrap();

        let new_lemmas: Vec<&str> =
            report.new.iter().map(|e| e.lemma.as_str()).collect();
        let box_lemmas: Vec<&str> =
            report.word_box.iter().map(|e| e.lemma.as_str()).collect();

        // Known 続ける excluded; flagged 黙秘 in word box; content nouns new;
        // function words and the suffix 者 never appear.
        assert!(box_lemmas.contains(&"黙秘"), "word_box: {box_lemmas:?}");
        assert!(!new_lemmas.contains(&"続ける"), "new: {new_lemmas:?}");
        assert!(new_lemmas.contains(&"容疑"), "new: {new_lemmas:?}");
        assert!(new_lemmas.contains(&"承認"), "new: {new_lemmas:?}");
        assert!(!new_lemmas.contains(&"者"), "new: {new_lemmas:?}");
        assert!(report.known_tokens >= 1);
    }
}
