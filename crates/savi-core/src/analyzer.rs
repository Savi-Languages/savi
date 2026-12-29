//! Per-language analyzers: surface text → lemma-resolved tokens.
//!
//! The trait and token types always compile; concrete analyzers are
//! feature-gated so Leon's fast `cargo test -p savi-core` loop stays light.
//! Japanese (`ja` feature) embeds lindera + IPADIC — pure Rust, dictionary
//! compiled into the binary, no external runtime (decided in the
//! 2026-06-10 lemmatization spike; see docs/learning/immersion-loop-design.md).
//!
//! The synthesis noise policy lives HERE as `AnalyzedToken::is_reportable`:
//! per-language POS knowledge stays with the analyzer so synthesis and
//! heard-event fan-out remain language-agnostic.

/// One analyzed token. `lemma` is the dictionary form; `reading` is the
/// analyzer's pronunciation (IPADIC: katakana yomi) when available.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzedToken {
    pub surface: String,
    pub lemma: String,
    /// Top-level POS in the analyzer's native tagset (e.g. 名詞, 動詞).
    pub pos: String,
    /// First POS subdivision (e.g. 固有名詞, 自立, 非自立).
    pub pos_sub: String,
    pub reading: Option<String>,
}

impl AnalyzedToken {
    /// Noise policy: should this token surface in synthesis reports and
    /// heard-event fan-out? Function words, proper nouns, numerals,
    /// suffixes, non-independent verbs/adjectives, interjections, fillers,
    /// and symbols are dropped — they would drown the report in tokens
    /// nobody mines (design doc, Milestone 1 step 4).
    pub fn is_reportable(&self) -> bool {
        match self.pos.as_str() {
            "名詞" => !matches!(
                self.pos_sub.as_str(),
                "固有名詞" | "数" | "非自立" | "接尾" | "代名詞" | "特殊"
            ),
            "動詞" | "形容詞" => self.pos_sub == "自立",
            "副詞" => true,
            // The universal tagset for analyzers without a real POS tagger
            // (e.g. Spanish): the analyzer already decided content vs noise.
            "content" => true,
            // 助詞/助動詞 (function words), 感動詞 (interjections), 記号
            // (symbols), 接続詞, 連体詞, フィラー, その他 — all noise; ditto
            // the universal "function" tag.
            _ => false,
        }
    }
}

/// A per-language analyzer. Implementations are chosen per language at
/// daemon startup — no fake-generic layer (both founders' docs agree).
pub trait Analyzer: Send + Sync {
    fn lang(&self) -> &'static str;
    fn analyze(&self, text: &str) -> Vec<AnalyzedToken>;

    /// Lemmas that should count as exposures / report candidates.
    fn reportable_lemmas(&self, text: &str) -> Vec<AnalyzedToken> {
        self.analyze(text)
            .into_iter()
            .filter(AnalyzedToken::is_reportable)
            .collect()
    }
}

use std::collections::HashMap;

use std::sync::{Arc, Mutex};

/// Lazily builds and caches per-language analyzers. Building one is expensive —
/// the Japanese analyzer embeds a ~50 MB dictionary — so a language's analyzer
/// is built only the FIRST time it's actually needed. A Spanish-only user never
/// pays to load Japanese. Cheap to construct, `Send + Sync`, shared app-wide.
#[derive(Default)]
pub struct AnalyzerRegistry {
    // Unknown language tags come from requests. Retain only analyzers.
    cache: Mutex<HashMap<String, Arc<dyn Analyzer>>>,
}

impl AnalyzerRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Pre-seed an analyzer for a language — for tests, or to register one the
    /// built-in factory doesn't know about.
    pub fn preload(&self, lang: &str, analyzer: Arc<dyn Analyzer>) {
        self.cache
            .lock()
            .unwrap()
            .insert(lang.to_string(), analyzer);
    }

    /// The analyzer for a language, built and cached on first use; `None` if
    /// no analyzer exists for it.
    pub fn get(&self, lang: &str) -> Option<Arc<dyn Analyzer>> {
        let mut cache = self.cache.lock().unwrap();
        if let Some(found) = cache.get(lang) {
            return Some(found.clone());
        }
        if crate::language_packs::required(lang).is_some_and(|p| !p.ready()) {
            return None;
        }
        let built = build_analyzer(lang)?;
        cache.insert(lang.to_string(), built.clone());
        Some(built)
    }
}

/// The built-in analyzer factory: which languages savi-core can analyze, and
/// the only place a language analyzer is constructed.
fn build_analyzer(lang: &str) -> Option<Arc<dyn Analyzer>> {
    match lang {
        #[cfg(feature = "ja")]
        "ja" => JaAnalyzer::new()
            .ok()
            .map(|a| Arc::new(a) as Arc<dyn Analyzer>),
        "es" => Some(Arc::new(es::EsAnalyzer) as Arc<dyn Analyzer>),
        #[cfg(feature = "fr")]
        "fr" => Some(Arc::new(fr::FrAnalyzer) as Arc<dyn Analyzer>),
        #[cfg(feature = "de")]
        "de" => Some(Arc::new(de::DeAnalyzer) as Arc<dyn Analyzer>),
        // English exists for ambient exposure: system audio whose detected
        // language is English still counts as (English) word exposure.
        "en" => Some(Arc::new(en::EnAnalyzer) as Arc<dyn Analyzer>),
        _ => None,
    }
}

mod dict_backed;

#[cfg(feature = "de")]
#[cfg(any(test, feature = "bundled-lemmas"))]
pub use de::DeAnalyzer;

pub use en::EnAnalyzer;

#[cfg(any(test, feature = "bundled-lemmas"))]
pub use es::EsAnalyzer;

#[cfg(feature = "fr")]
#[cfg(any(test, feature = "bundled-lemmas"))]
pub use fr::FrAnalyzer;

mod es;

#[cfg(feature = "fr")]
mod fr;

#[cfg(feature = "de")]
mod de;

mod en;

#[cfg(feature = "ja")]
pub use ja::JaAnalyzer;

#[cfg(feature = "ja")]
mod ja;

#[cfg(test)]
mod tests;

#[cfg(all(test, feature = "ja"))]
mod ja_tests;

#[cfg(all(test, feature = "fr"))]
mod fr_tests;

#[cfg(all(test, feature = "de"))]
mod de_tests;
