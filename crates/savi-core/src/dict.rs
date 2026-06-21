//! JP→EN dictionary lookup (JMdict), embedded in the binary via the `jmdict`
//! crate so hover/tap definitions work offline — no third-party extension.
//!
//! Behind the `dict` feature: the dataset is large, so the analyzer-only and
//! default `cargo test` loops don't pay for it. A `form → entries` index is
//! built once (lazily, or via [`warm`] at daemon startup); lookups are then a
//! single hash hit.

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::annotate::{contains_kanji, AnnotatedToken};

/// One sense (meaning group) of a dictionary entry.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictSense {
    /// Part-of-speech tags (e.g. "Noun", "Ichidan verb").
    pub pos: Vec<String>,
    /// English glosses for this sense.
    pub glosses: Vec<String>,
}

/// A dictionary entry whose kanji or reading matched the looked-up term.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictEntry {
    /// Kanji form(s); empty for kana-only words.
    pub kanji: Vec<String>,
    /// Kana reading(s).
    pub readings: Vec<String>,
    pub senses: Vec<DictSense>,
}

static INDEX: OnceLock<HashMap<&'static str, Vec<jmdict::Entry>>> = OnceLock::new();

/// Build (or fetch) the `surface form → entries` index over the embedded
/// dataset. Every kanji element and reading element becomes a key.
fn index() -> &'static HashMap<&'static str, Vec<jmdict::Entry>> {
    INDEX.get_or_init(|| {
        let mut map: HashMap<&'static str, Vec<jmdict::Entry>> = HashMap::new();
        for entry in jmdict::entries() {
            for k in entry.kanji_elements() {
                map.entry(k.text).or_default().push(entry);
            }
            for r in entry.reading_elements() {
                map.entry(r.text).or_default().push(entry);
            }
        }
        map
    })
}

/// Force the index to build now (e.g. at daemon startup) so the first lookup
/// isn't slow. Returns the number of indexed surface forms.
pub fn warm() -> usize {
    index().len()
}

/// Look up `term` (a dictionary form or a surface form) → matching entries,
/// empty when nothing matches. English glosses only.
pub fn lookup(term: &str) -> Vec<DictEntry> {
    let Some(entries) = index().get(term) else {
        return Vec::new();
    };
    // Rank by commonness so an everyday word outranks rare/archaic homonyms —
    // e.g. ない resolves to 無い ("not; nonexistent") before a rare homonym, and
    // a hovered fragment lands on its common sense first.
    let mut ranked: Vec<jmdict::Entry> = entries.clone();
    ranked.sort_by_key(|e| commonness_key(e, term));
    ranked
        .iter()
        .map(|entry| DictEntry {
            kanji: entry.kanji_elements().map(|k| k.text.to_string()).collect(),
            readings: entry.reading_elements().map(|r| r.text.to_string()).collect(),
            senses: entry
                .senses()
                .map(|sense| DictSense {
                    pos: sense.parts_of_speech().map(|p| format!("{p:?}")).collect(),
                    glosses: sense
                        .glosses()
                        .filter(|g| g.language == jmdict::GlossLanguage::English)
                        .map(|g| g.text.to_string())
                        .collect(),
                })
                .filter(|s| !s.glosses.is_empty())
                .collect(),
        })
        .collect()
}

/// Ranking key for an entry MATCHED by `term` (lower sorts first → shown first).
/// Commonness is judged by the element that actually matched: an entry like 地震
/// (common as じしん) must NOT rank high for its rare alternate reading ない. Order:
/// (1) matched-form common before uncommon; (2) the matched form being the entry's
/// PRIMARY (first) kanji/reading before a minor alternate — this separates the
/// everyday sense (無い's headword reading ない) from rare homonyms even when
/// neither carries a JMdict priority tag; (3) lower frequency bucket (nfXX; lower =
/// more frequent; a 0/absent bucket sorts last). Priorities come from jmdict-enums.
fn commonness_key(entry: &jmdict::Entry, term: &str) -> (bool, bool, u32) {
    let mut common = false;
    let mut bucket = u32::MAX;
    let matched = entry
        .kanji_elements()
        .filter(|k| k.text == term)
        .map(|k| k.priority)
        .chain(entry.reading_elements().filter(|r| r.text == term).map(|r| r.priority));
    for p in matched {
        if p.is_common() {
            common = true;
        }
        if p.frequency_bucket != 0 {
            bucket = bucket.min(p.frequency_bucket as u32);
        }
    }
    let primary = entry.kanji_elements().next().map(|k| k.text) == Some(term)
        || entry.reading_elements().next().map(|r| r.text) == Some(term);
    (!common, !primary, bucket)
}

/// Whether `term` is a JMdict headword (any kanji or reading form). Cheap — one
/// index hit, no entry projection. Used to repair over-segmented compounds.
pub fn is_headword(term: &str) -> bool {
    index().get(term).is_some_and(|e| !e.is_empty())
}

/// Greedily merge adjacent tokens whose concatenated surface is a JMdict headword,
/// repairing analyzer over-segmentation of compounds. IPADIC splits 理事長選 into
/// 理事 + 長 + 選, but 理事長 IS a JMdict entry, so hovering any part should resolve
/// 理事長 ("board chairman") rather than the bare fragment 長. The merged token's
/// text is the exact concatenation — so the surfaces still reproduce the line (the
/// hover-offset invariant from [`annotate_line`](crate::annotate::annotate_line)
/// holds) — and its reading is the concatenation of the parts' furigana.
pub fn merge_compounds(tokens: Vec<AnnotatedToken>) -> Vec<AnnotatedToken> {
    const MAX_MERGE: usize = 4; // longest compound (in tokens) we'll try to rebuild
    let mut out: Vec<AnnotatedToken> = Vec::with_capacity(tokens.len());
    let mut i = 0;
    while i < tokens.len() {
        // Longest run starting at i (>= 2 tokens) whose concatenation is a headword.
        let mut end = i + 1; // exclusive; default = no merge (token i alone)
        let mut surface = tokens[i].text.clone();
        for n in 1..MAX_MERGE {
            let Some(tok) = tokens.get(i + n) else { break };
            if tok.text.trim().is_empty() {
                break; // never merge across a phrase-boundary gap
            }
            surface.push_str(&tok.text);
            if is_headword(&surface) {
                end = i + n + 1;
            }
        }
        if end > i + 1 {
            let text: String = tokens[i..end].iter().map(|t| t.text.as_str()).collect();
            let reading = if contains_kanji(&text) {
                Some(
                    tokens[i..end]
                        .iter()
                        .map(|t| t.reading.clone().unwrap_or_else(|| t.text.clone()))
                        .collect::<String>(),
                )
            } else {
                None
            };
            out.push(AnnotatedToken { text: text.clone(), reading, lemma: Some(text) });
            i = end;
        } else {
            out.push(tokens[i].clone());
            i += 1;
        }
    }
    out
}

/// One example word containing a kanji (for the kanji breakdown).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanjiExample {
    pub word: String,
    pub reading: String,
}

/// Up to `limit` common compound words containing `kanji`. Built from the
/// JMdict surface-form index (same offline dataset as [`lookup`]). Prefers
/// kanji-dense 2-3 char compounds and skips slang / honorific-prefixed forms
/// (お…, サ店, …) so the examples read as real vocabulary, not noise.
pub fn words_with_kanji(kanji: char, limit: usize) -> Vec<KanjiExample> {
    fn is_katakana(c: char) -> bool {
        ('\u{30A0}'..='\u{30FF}').contains(&c)
    }
    fn is_cjk(c: char) -> bool {
        ('\u{4E00}'..='\u{9FFF}').contains(&c)
    }

    let mut forms: Vec<&'static str> = index()
        .keys()
        .filter(|form| {
            let n = form.chars().count();
            (2..=4).contains(&n)
                && form.contains(kanji)
                && !form.starts_with('お')
                && !form.starts_with('ご')
                && !form.chars().any(is_katakana)
        })
        .copied()
        .collect();
    // Kanji-dense words first (fewer kana = a real compound), then shorter.
    forms.sort_by(|a, b| {
        let kana = |s: &str| s.chars().filter(|c| !is_cjk(*c)).count();
        kana(a)
            .cmp(&kana(b))
            .then_with(|| a.chars().count().cmp(&b.chars().count()))
            .then_with(|| a.cmp(b))
    });
    forms
        .into_iter()
        .take(limit)
        .map(|form| {
            let reading = index()
                .get(form)
                .and_then(|entries| entries.first())
                .and_then(|e| e.reading_elements().next())
                .map(|r| r.text.to_string())
                .unwrap_or_default();
            KanjiExample { word: form.to_string(), reading }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all_glosses(entries: &[DictEntry]) -> Vec<String> {
        entries
            .iter()
            .flat_map(|e| e.senses.iter())
            .flat_map(|s| s.glosses.iter())
            .cloned()
            .collect()
    }

    #[test]
    fn looks_up_a_common_kanji_word() {
        let entries = lookup("猫");
        assert!(!entries.is_empty(), "猫 should be in JMdict");
        let glosses = all_glosses(&entries);
        assert!(
            glosses.iter().any(|g| g.to_lowercase().contains("cat")),
            "expected 'cat' among glosses, got {glosses:?}"
        );
        // The reading is carried for display.
        assert!(entries.iter().any(|e| e.readings.iter().any(|r| r == "ねこ")));
    }

    #[test]
    fn looks_up_by_kana_reading_too() {
        assert!(!lookup("ねこ").is_empty(), "the reading ねこ should resolve");
    }

    #[test]
    fn unknown_term_is_empty() {
        assert!(lookup("ぜったいにじしょにのっていないことば").is_empty());
    }

    #[test]
    fn warm_indexes_many_forms() {
        assert!(warm() > 10_000, "the embedded dataset should index many forms");
    }

    #[test]
    fn ranks_the_common_meaning_ahead_of_rare_homonyms() {
        // The reported bug: hovering ない surfaced rare homonyms (earthquake /
        // deceased) ahead of the everyday 無い ("not; nonexistent"). Ranking by
        // commonness must put the common meaning first.
        let entries = lookup("ない");
        assert!(!entries.is_empty(), "ない should resolve");
        // 地震 ("earthquake") carries ない only as a rare alternate reading; the
        // everyday meaning (無い / the kana ない, "not; nonexistent") must rank first.
        let first = all_glosses(&entries).first().cloned().unwrap_or_default().to_lowercase();
        assert!(
            !first.contains("earthquake") && !first.contains("inside"),
            "common meaning must outrank rare homonyms; first gloss = {first:?}"
        );
    }

    #[test]
    fn merges_an_over_split_compound_and_keeps_the_line_intact() {
        // IPADIC splits 理事長 into 理事 + 長; 理事長 is a JMdict headword, so merge.
        let tokens = vec![
            AnnotatedToken { text: "理事".into(), reading: Some("りじ".into()), lemma: Some("理事".into()) },
            AnnotatedToken { text: "長".into(), reading: Some("ちょう".into()), lemma: Some("長".into()) },
            AnnotatedToken { text: "選".into(), reading: Some("せん".into()), lemma: Some("選".into()) },
        ];
        let merged = merge_compounds(tokens);
        assert_eq!(merged.len(), 2, "理事+長 merge; 選 stays: {merged:?}");
        assert_eq!(merged[0].text, "理事長");
        assert_eq!(merged[0].reading.as_deref(), Some("りじちょう"));
        assert_eq!(merged[0].lemma.as_deref(), Some("理事長"));
        // Surfaces still concatenate back to the original line.
        let joined: String = merged.iter().map(|t| t.text.clone()).collect();
        assert_eq!(joined, "理事長選");
    }

    #[test]
    fn merge_leaves_non_compounds_untouched() {
        let tokens = vec![
            AnnotatedToken { text: "猫".into(), reading: Some("ねこ".into()), lemma: Some("猫".into()) },
            AnnotatedToken { text: "が".into(), reading: None, lemma: None },
        ];
        let merged = merge_compounds(tokens.clone());
        assert_eq!(merged, tokens, "猫 + が is not a headword; no merge");
    }
}
