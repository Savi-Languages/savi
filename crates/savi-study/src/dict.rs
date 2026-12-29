//! JP→EN dictionary lookup (JMdict), embedded in the binary via the `jmdict`
//! crate so hover/tap definitions work offline — no third-party extension.
//!
//! Behind the `dict` feature: the dataset is large, so the analyzer-only and
//! default `cargo test` loops don't pay for it. A `form → entries` index is
//! built once (lazily, or via [`warm`] at daemon startup); lookups are then a
//! single hash hit.

mod compounds;
mod examples;
mod grammar;
mod lookup_impl;

pub use compounds::merge_compounds;
pub use examples::{words_with_kanji, KanjiExample};
pub use grammar::grammar_entry;
use lookup_impl::{commonness_key, index};
pub use lookup_impl::{is_headword, lookup, warm};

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

#[cfg(test)]
mod tests;

/// Reference metadata, with its evidence limits preserved in the API names.
pub fn reading_metadata(term: &str) -> serde_json::Value {
    static LEVELS: OnceLock<HashMap<String, u8>> = OnceLock::new();
    let levels = LEVELS.get_or_init(|| {
        serde_json::from_str(include_str!("data/kanji-levels.json"))
            .unwrap_or_default()
    });
    let priorities = index()
        .get(term)
        .into_iter()
        .flatten()
        .map(|e| commonness_key(e, term))
        .collect::<Vec<_>>();
    let bucket = priorities
        .iter()
        .map(|p| p.2)
        .filter(|v| *v != u32::MAX)
        .min();
    let kanji: Vec<_> = term
        .chars()
        .filter_map(|c| {
            levels.get(&c.to_string()).map(|level| {
                serde_json::json!({ "kanji": c.to_string(), "level": level })
            })
        })
        .collect();
    serde_json::json!({
        "common": priorities.iter().any(|p| !p.0),
        "frequencyBand": bucket.map(|b| serde_json::json!({
            "min": (b - 1) * 500 + 1,
            "max": b * 500,
            "source": "JMdict newspaper frequency",
        })),
        "kanjiLevels": kanji,
        "levelSource": "Unofficial JLPT kanji levels · kanji-data / Jonathan \
                        Waller",
    })
}

#[cfg(test)]
mod reading_metadata_tests;
