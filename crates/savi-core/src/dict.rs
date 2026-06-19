//! JP→EN dictionary lookup (JMdict), embedded in the binary via the `jmdict`
//! crate so hover/tap definitions work offline — no third-party extension.
//!
//! Behind the `dict` feature: the dataset is large, so the analyzer-only and
//! default `cargo test` loops don't pay for it. A `form → entries` index is
//! built once (lazily, or via [`warm`] at daemon startup); lookups are then a
//! single hash hit.

use std::collections::HashMap;
use std::sync::OnceLock;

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
    entries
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
}
