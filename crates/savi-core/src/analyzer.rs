//! Per-language analyzers: surface text → lemma-resolved tokens.
//!
//! The trait and token types always compile; concrete analyzers are
//! feature-gated so Leon's fast `cargo test -p savi-core` loop stays light.
//! Japanese (`ja` feature) embeds lindera + IPADIC — pure Rust, dictionary
//! compiled into the binary, no external runtime (decided in the
//! 2026-06-10 lemmatization spike; see docs/immersion-loop-design.md).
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
            // 助詞/助動詞 (function words), 感動詞 (interjections), 記号
            // (symbols), 接続詞, 連体詞, フィラー, その他 — all noise.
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
    // `None` caches "this language has no analyzer" so we don't retry the build.
    cache: Mutex<HashMap<String, Option<Arc<dyn Analyzer>>>>,
}

impl AnalyzerRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Pre-seed an analyzer for a language — for tests, or to register one the
    /// built-in factory doesn't know about.
    pub fn preload(&self, lang: &str, analyzer: Arc<dyn Analyzer>) {
        self.cache.lock().unwrap().insert(lang.to_string(), Some(analyzer));
    }

    /// The analyzer for a language, built and cached on first use; `None` if
    /// no analyzer exists for it.
    pub fn get(&self, lang: &str) -> Option<Arc<dyn Analyzer>> {
        let mut cache = self.cache.lock().unwrap();
        if let Some(found) = cache.get(lang) {
            return found.clone();
        }
        let built = build_analyzer(lang);
        cache.insert(lang.to_string(), built.clone());
        built
    }
}

/// The built-in analyzer factory: which languages savi-core can analyze, and
/// the only place a language analyzer is constructed.
fn build_analyzer(lang: &str) -> Option<Arc<dyn Analyzer>> {
    match lang {
        #[cfg(feature = "ja")]
        "ja" => JaAnalyzer::new().ok().map(|a| Arc::new(a) as Arc<dyn Analyzer>),
        _ => None,
    }
}

#[cfg(feature = "ja")]
pub use ja::JaAnalyzer;

#[cfg(feature = "ja")]
mod ja {
    use super::{AnalyzedToken, Analyzer};
    use lindera::dictionary::{load_embedded_dictionary, DictionaryKind};
    use lindera::mode::Mode;
    use lindera::segmenter::Segmenter;
    use lindera::tokenizer::Tokenizer;

    /// Japanese analyzer: lindera + embedded IPADIC.
    ///
    /// IPADIC detail layout: [POS, sub1, sub2, sub3, conj_type, conj_form,
    /// base form, reading, pronunciation]. Construction loads the embedded
    /// dictionary (~50 MB in-binary) — build one and share it.
    pub struct JaAnalyzer {
        tokenizer: Tokenizer,
    }

    impl JaAnalyzer {
        pub fn new() -> Result<Self, lindera::error::LinderaError> {
            let dictionary = load_embedded_dictionary(DictionaryKind::IPADIC)?;
            let segmenter = Segmenter::new(Mode::Normal, dictionary, None);
            Ok(Self { tokenizer: Tokenizer::new(segmenter) })
        }
    }

    impl Analyzer for JaAnalyzer {
        fn lang(&self) -> &'static str {
            "ja"
        }

        fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
            let Ok(mut tokens) = self.tokenizer.tokenize(text) else {
                return Vec::new();
            };
            tokens
                .iter_mut()
                .map(|token| {
                    let surface = token.surface.to_string();
                    let details: Vec<String> =
                        token.details().iter().map(|d| d.to_string()).collect();
                    let get = |i: usize| details.get(i).map(String::as_str).unwrap_or("*");
                    let lemma = match get(6) {
                        "*" | "" => surface.clone(),
                        base => base.to_string(),
                    };
                    let reading = match get(7) {
                        "*" | "" => None,
                        r => Some(r.to_string()),
                    };
                    AnalyzedToken {
                        lemma,
                        pos: get(0).to_string(),
                        pos_sub: get(1).to_string(),
                        reading,
                        surface,
                    }
                })
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tok(pos: &str, pos_sub: &str) -> AnalyzedToken {
        AnalyzedToken {
            surface: "x".into(),
            lemma: "x".into(),
            pos: pos.into(),
            pos_sub: pos_sub.into(),
            reading: None,
        }
    }

    #[test]
    fn noise_policy_keeps_content_words_only() {
        assert!(tok("名詞", "一般").is_reportable());
        assert!(tok("名詞", "サ変接続").is_reportable());
        assert!(tok("動詞", "自立").is_reportable());
        assert!(tok("形容詞", "自立").is_reportable());
        assert!(tok("副詞", "一般").is_reportable());

        // Noise: proper nouns, numerals, suffixes, non-independent verbs,
        // function words, interjections, symbols.
        assert!(!tok("名詞", "固有名詞").is_reportable());
        assert!(!tok("名詞", "数").is_reportable());
        assert!(!tok("名詞", "接尾").is_reportable());
        assert!(!tok("名詞", "代名詞").is_reportable());
        assert!(!tok("動詞", "非自立").is_reportable());
        assert!(!tok("助詞", "係助詞").is_reportable());
        assert!(!tok("助動詞", "*").is_reportable());
        assert!(!tok("感動詞", "*").is_reportable());
        assert!(!tok("記号", "句点").is_reportable());
    }

    struct Fake;
    impl Analyzer for Fake {
        fn lang(&self) -> &'static str {
            "xx"
        }
        fn analyze(&self, _text: &str) -> Vec<AnalyzedToken> {
            vec![]
        }
    }

    #[test]
    fn registry_serves_preloaded_and_none_for_unknown() {
        let reg = AnalyzerRegistry::new();
        reg.preload("xx", Arc::new(Fake));
        assert_eq!(reg.get("xx").map(|a| a.lang()), Some("xx"));
        // A language with no built-in analyzer and no preload resolves to None.
        assert!(reg.get("zz").is_none());
    }
}

#[cfg(all(test, feature = "ja"))]
mod ja_tests {
    use super::*;

    fn analyzer() -> JaAnalyzer {
        JaAnalyzer::new().expect("embedded IPADIC loads")
    }

    #[test]
    fn registry_builds_japanese_lazily_on_first_get() {
        let reg = AnalyzerRegistry::new();
        // Nothing is loaded until asked; the first get for "ja" builds it.
        let ja = reg.get("ja").expect("ja analyzer builds lazily");
        assert_eq!(ja.lang(), "ja");
        // Cached afterwards — a second get resolves from the cache.
        assert!(reg.get("ja").is_some());
    }

    #[test]
    fn conjugated_verbs_fold_to_dictionary_form() {
        let a = analyzer();
        let lemmas: Vec<String> =
            a.analyze("昨日友達とラーメンを食べた").into_iter().map(|t| t.lemma).collect();
        assert!(lemmas.contains(&"食べる".to_string()), "lemmas: {lemmas:?}");
    }

    #[test]
    fn readings_come_back_in_katakana() {
        let a = analyzer();
        let tokens = a.analyze("容疑者は黙秘を続けています");
        let mokuhi = tokens.iter().find(|t| t.lemma == "黙秘").expect("黙秘 found");
        assert_eq!(mokuhi.reading.as_deref(), Some("モクヒ"));
    }

    #[test]
    fn reportable_lemmas_apply_noise_policy_end_to_end() {
        let a = analyzer();
        // 東京 is a proper noun (dropped); 行く is a content verb (kept);
        // に/た are function words (dropped).
        let lemmas: Vec<String> =
            a.reportable_lemmas("東京に行った").into_iter().map(|t| t.lemma).collect();
        assert_eq!(lemmas, vec!["行く".to_string()], "got: {lemmas:?}");
    }

    #[test]
    fn auxiliary_chain_drops_non_independent_verbs() {
        let a = analyzer();
        // 続けています: keep 続ける (自立), drop いる (非自立) + ます (助動詞).
        let lemmas: Vec<String> =
            a.reportable_lemmas("容疑者は黙秘を続けています").into_iter().map(|t| t.lemma).collect();
        assert!(lemmas.contains(&"続ける".to_string()), "got: {lemmas:?}");
        assert!(!lemmas.contains(&"いる".to_string()), "got: {lemmas:?}");
        // 容疑 and 黙秘 are content nouns and must survive; 者 is a suffix.
        assert!(lemmas.contains(&"黙秘".to_string()), "got: {lemmas:?}");
        assert!(!lemmas.contains(&"者".to_string()), "got: {lemmas:?}");
    }
}
