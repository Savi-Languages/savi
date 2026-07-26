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
        // Spanish is a first dogfood language (Leon). No feature gate: the
        // analyzer is a few KB of stopwords, not a 50 MB dictionary.
        "es" => Some(Arc::new(es::EsAnalyzer) as Arc<dyn Analyzer>),
        // English exists for ambient exposure: system audio whose detected
        // language is English still counts as (English) word exposure.
        "en" => Some(Arc::new(en::EnAnalyzer) as Arc<dyn Analyzer>),
        _ => None,
    }
}

pub use en::EnAnalyzer;
pub use es::EsAnalyzer;

mod es {
    use super::{AnalyzedToken, Analyzer};
    use std::collections::{HashMap, HashSet};
    use std::sync::OnceLock;

    /// Spanish analyzer with DICTIONARY-BACKED lemmatization: Unicode-letter
    /// tokenization, then form→lemma lookup in the vendored lemmatization
    /// list (≈500k forms; `entiendo`/`entendés` → `entender`, `niña` →
    /// `niño`), with a Rioplatense-voseo fallback rule and the lowercase
    /// surface as the last resort. Events store surfaces and lemmas are
    /// recomputed at Level 2, so this upgrade (2026-07) improved every
    /// historical report retroactively — the same holds for the next one.
    /// Noise policy: function-word stoplist applied to BOTH the surface and
    /// its lemma (so `fuiste` → `ser` filters like `ser` itself does).
    ///
    /// Data: `data/lemmatization-es.txt` (Open Database License — see
    /// `data/LEMMATIZATION-ES-ATTRIBUTION.md`), `lemma<TAB>form` per line,
    /// UTF-8 BOM + CRLF, vendored byte-exact. Loaded lazily on first use
    /// (~40 MB resident once loaded; zero-copy slices into the static text).
    pub struct EsAnalyzer;

    struct LemmaTable {
        /// form (lowercase) → lemma. First entry wins on ambiguous forms
        /// (the dataset maps e.g. `vino` → `venir`; wine loses).
        by_form: HashMap<&'static str, &'static str>,
        /// Every lemma in the dataset — validates the voseo fallback so it
        /// can never invent a non-word ("andrés" must not become "andrer").
        lemmas: HashSet<&'static str>,
    }

    fn lemma_table() -> &'static LemmaTable {
        static TABLE: OnceLock<LemmaTable> = OnceLock::new();
        TABLE.get_or_init(|| {
            let raw = include_str!("../data/lemmatization-es.txt");
            let mut by_form = HashMap::with_capacity(510_000);
            let mut lemmas = HashSet::with_capacity(90_000);
            for line in raw.lines() {
                let line = line.trim_start_matches('\u{feff}').trim_end_matches('\r');
                let Some((lemma, form)) = line.split_once('\t') else { continue };
                if lemma.is_empty() || form.is_empty() {
                    continue;
                }
                by_form.entry(form).or_insert(lemma);
                lemmas.insert(lemma);
            }
            LemmaTable { by_form, lemmas }
        })
    }

    /// The lemma for a lowercased surface: dictionary first; then the
    /// Rioplatense voseo present tense, which the dataset lacks (hablás →
    /// hablar, entendés → entender — stem + ar/er/ir, accepted only when
    /// that infinitive is a known lemma); else the surface itself.
    fn lemmatize(lower: &str) -> String {
        let table = lemma_table();
        if let Some(lemma) = table.by_form.get(lower) {
            return (*lemma).to_string();
        }
        for (suffix, infinitive_ending) in [("ás", "ar"), ("és", "er"), ("ís", "ir")] {
            if let Some(stem) = lower.strip_suffix(suffix) {
                if stem.chars().count() >= 2 {
                    let candidate = format!("{stem}{infinitive_ending}");
                    if table.lemmas.contains(candidate.as_str()) {
                        return candidate;
                    }
                }
            }
        }
        lower.to_string()
    }

    /// Structural function words: articles, pronouns, prepositions,
    /// conjunctions, and the ser/estar/haber cores. Lowercase.
    ///
    /// **Deliberately NOT a frequency list.** This filter runs at INGEST — a
    /// dropped token never becomes a `TokenEncounter` at all — so unlike
    /// lemmatization, which is re-derived at read time, anything excluded here
    /// is excluded from history permanently and unrecoverably. The bar for
    /// membership is therefore "glossing this would be noise for every learner
    /// forever", not "this word is common".
    ///
    /// Words REMOVED after the founder found `más` unglossable, untrackable
    /// and absent from the word list: `más`, `bien`, `muy`, `también`,
    /// `tampoco`, `algo`, `así`, `aunque`, `según`. Those are lexical items on
    /// any A1 wordlist, not grammatical glue — a beginner has to learn them,
    /// and they self-resolve once learned because the gloss threshold reads
    /// the scheduler's proficiency. A hardcoded list pre-empting that decision
    /// was the bug.
    ///
    /// Kept in sync with the extension's `SPANISH_STOPWORDS` mirror
    /// (asbplayer `extension/src/savi/gloss.ts`), which must never gloss a
    /// word this list makes unreviewable.
    const STOPWORDS: &[&str] = &[
        "a", "al", "ante", "aquel", "aquella", "aquello", "aqui", "aquí",
        "bajo", "como", "cómo", "con", "contra", "cual", "cuál", "cuando",
        "cuándo", "de", "del", "desde", "donde", "dónde", "e", "el", "él", "ella", "ellas",
        "ellos", "en", "entre", "era", "eran", "eres", "es", "esa", "ese", "eso", "esta",
        "está", "estaba", "estamos", "están", "estar", "estas", "este", "esto", "estos",
        "estoy", "fue", "fueron", "ha", "haber", "había", "han", "has", "hasta", "hay",
        "he", "la", "las", "le", "les", "lo", "los", "me", "mi", "mis",
        "ni", "no", "nos", "nosotros", "nuestra", "nuestro", "o", "os", "para", "pero",
        "por", "porque", "pues", "que", "qué", "quien", "quién", "se", "ser",
        "si", "sí", "sido", "sin", "sobre", "somos", "son", "soy", "su", "sus",
        "te", "tras", "tu", "tú", "tus", "u", "un", "una", "unas", "unos",
        "usted", "ustedes", "vosotros", "y", "ya", "yo",
    ];

    fn stopwords() -> &'static HashSet<&'static str> {
        static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
        SET.get_or_init(|| STOPWORDS.iter().copied().collect())
    }

    impl Analyzer for EsAnalyzer {
        fn lang(&self) -> &'static str {
            "es"
        }

        fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
            // Words are runs of alphabetic chars (covers á é í ó ú ü ñ).
            // Digits/punctuation split and are never emitted as tokens.
            text.split(|c: char| !c.is_alphabetic())
                .filter(|w| !w.is_empty())
                .map(|surface| {
                    let lower = surface.to_lowercase();
                    let lemma = lemmatize(&lower);
                    // Noise on surface OR lemma: conjugated forms of function
                    // words (`fuiste` → `ser`) filter like their lemma does.
                    let noise = lower.chars().count() < 2
                        || stopwords().contains(lower.as_str())
                        || stopwords().contains(lemma.as_str());
                    AnalyzedToken {
                        surface: surface.to_string(),
                        pos: if noise { "function" } else { "content" }.to_string(),
                        pos_sub: String::new(),
                        reading: None,
                        lemma,
                    }
                })
                .collect()
        }
    }
}

mod en {
    use super::{AnalyzedToken, Analyzer};
    use std::collections::HashSet;
    use std::sync::OnceLock;

    /// English analyzer, the same deliberately-simple shape as [`super::es`]:
    /// alphabetic-run tokenization, lowercase surface as the lemma, and a
    /// function-word stoplist as the noise policy. Exists so ambient audio
    /// detected as English stores English exposure.
    pub struct EnAnalyzer;

    /// Function words: articles, pronouns, prepositions, conjunctions,
    /// auxiliaries, and grammar adverbs. Lowercase.
    const STOPWORDS: &[&str] = &[
        "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "as", "at",
        "be", "because", "been", "before", "being", "but", "by", "can", "could", "did",
        "do", "does", "doing", "down", "for", "from", "had", "has", "have", "having",
        "he", "her", "here", "hers", "him", "his", "how", "i", "if", "in", "into", "is",
        "it", "its", "just", "me", "mine", "more", "most", "my", "no", "not", "now",
        "of", "off", "on", "only", "or", "other", "our", "ours", "out", "over", "own",
        "she", "should", "so", "some", "such", "than", "that", "the", "their", "theirs",
        "them", "then", "there", "these", "they", "this", "those", "through", "to",
        "too", "under", "until", "up", "very", "was", "we", "were", "what", "when",
        "where", "which", "while", "who", "whom", "why", "will", "with", "would",
        "you", "your", "yours",
    ];

    fn stopwords() -> &'static HashSet<&'static str> {
        static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
        SET.get_or_init(|| STOPWORDS.iter().copied().collect())
    }

    impl Analyzer for EnAnalyzer {
        fn lang(&self) -> &'static str {
            "en"
        }

        fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
            text.split(|c: char| !c.is_alphabetic())
                .filter(|w| !w.is_empty())
                .map(|surface| {
                    let lemma = surface.to_lowercase();
                    let noise = lemma.chars().count() < 2 || stopwords().contains(lemma.as_str());
                    AnalyzedToken {
                        surface: surface.to_string(),
                        pos: if noise { "function" } else { "content" }.to_string(),
                        pos_sub: String::new(),
                        reading: None,
                        lemma,
                    }
                })
                .collect()
        }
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

    #[test]
    fn registry_builds_spanish() {
        let reg = AnalyzerRegistry::new();
        assert_eq!(reg.get("es").map(|a| a.lang()), Some("es"));
    }

    #[test]
    fn spanish_lemmatizes_through_the_dictionary() {
        let tokens = EsAnalyzer.analyze("¡La niña COMIÓ manzanas rápidamente!");
        let lemmas: Vec<&str> = tokens.iter().map(|t| t.lemma.as_str()).collect();
        // Dictionary lemmas: comió→comer, manzanas→manzana, niña→niño (the
        // dataset folds gender); rápidamente is absent → surface fallback.
        assert_eq!(lemmas, vec!["el", "niño", "comer", "manzana", "rápidamente"]);
        // Surfaces keep their original casing; punctuation never tokenizes.
        assert_eq!(tokens[2].surface, "COMIÓ");
    }

    #[test]
    fn spanish_merges_conjugations_onto_one_lemma() {
        // The word-box complaint that motivated this: entendés (voseo, via
        // the fallback rule — the dataset lacks voseo) and entiendo (dict)
        // must land on the SAME lemma.
        let a = &EsAnalyzer.reportable_lemmas("entendés")[0];
        let b = &EsAnalyzer.reportable_lemmas("entiendo")[0];
        assert_eq!(a.lemma, "entender");
        assert_eq!(b.lemma, "entender");

        // More voseo: hablás→hablar, vivís→vivir.
        assert_eq!(EsAnalyzer.reportable_lemmas("hablás")[0].lemma, "hablar");
        assert_eq!(EsAnalyzer.reportable_lemmas("vivís")[0].lemma, "vivir");
        // The voseo rule never invents non-words: a dictionary-missing name
        // ending in -és stays itself.
        assert_eq!(EsAnalyzer.analyze("zzandrés")[0].lemma, "zzandrés");
    }

    #[test]
    fn spanish_noise_policy_drops_function_words_and_short_tokens() {
        let lemmas: Vec<String> = EsAnalyzer
            .reportable_lemmas("Yo no quería hablar con ella de eso, ¿sabes? 123")
            .into_iter()
            .map(|t| t.lemma)
            .collect();
        // Content words survive AS LEMMAS (quería→querer, sabes→saber);
        // yo/no/con/ella/de/eso are stopwords, numbers never tokenize, and
        // single letters are noise.
        assert_eq!(lemmas, vec!["querer", "hablar", "saber"]);
    }

    #[test]
    fn spanish_filters_conjugated_function_words_via_their_lemma() {
        // "estuvieron"/"seré" are not in the stoplist but lemmatize to
        // "estar"/"ser", which are — the lemma-level check keeps auxiliary
        // conjugations out of reports while real verbs survive as lemmas.
        let tokens = EsAnalyzer.reportable_lemmas("estuvieron seré corriendo");
        let lemmas: Vec<&str> = tokens.iter().map(|t| t.lemma.as_str()).collect();
        assert_eq!(lemmas, vec!["correr"]);
    }

    #[test]
    fn common_lexical_adverbs_are_reportable_not_grammar() {
        // The founder's report: "más" in "no sé qué más querés" was never
        // glossed, never translated, and absent from the word list — because
        // it sat in STOPWORDS, and that filter runs at INGEST, so no encounter
        // was ever written. These nine are lexical items on any A1 wordlist,
        // not grammatical glue; a beginner has to learn them.
        for word in ["más", "bien", "muy", "también", "tampoco", "algo", "así", "aunque", "según"] {
            let lemmas = EsAnalyzer.reportable_lemmas(word);
            assert!(!lemmas.is_empty(), "{word} must be trackable and glossable");
        }

        // The founder's own line, end to end.
        let lemmas: Vec<String> = EsAnalyzer
            .reportable_lemmas("no sé qué más querés")
            .into_iter()
            .map(|t| t.lemma)
            .collect();
        assert!(lemmas.contains(&"más".to_string()), "got {lemmas:?}");

        // …while the structural glue around it stays filtered. That is the
        // distinction the list is now drawing.
        for word in ["el", "la", "de", "que", "y", "se", "lo", "por", "para"] {
            assert!(
                EsAnalyzer.reportable_lemmas(word).is_empty(),
                "{word} is structural and must stay filtered"
            );
        }
    }

    #[test]
    fn glossable_words_are_always_reviewable_words() {
        // The founder's worry, concretely: "voy" is glossed on screen but — if
        // the analyzer dropped it — could never enter review, so it would stay
        // glossed forever with no way to learn it. The two filters must nest:
        // anything the extension glosses has to survive `reportable_lemmas`.
        //
        // The extension's stoplist is SURFACE-form (ported from STOPWORDS),
        // while this side ALSO drops conjugations whose LEMMA is a function
        // word. That asymmetry is exactly where a word can fall through, so
        // pin the founder's example and its neighbours.
        let lemmas = |text: &str| -> Vec<String> {
            EsAnalyzer.reportable_lemmas(text).into_iter().map(|t| t.lemma).collect()
        };

        // "voy" → "ir": a real content verb, kept. It can be glossed AND
        // reviewed, so the loop closes.
        assert_eq!(lemmas("voy"), vec!["ir"], "voy must stay reviewable");

        // "fuimos" maps to BOTH `ir` and `ser`; the `ir` reading wins, so it
        // stays reportable — and the extension must keep glossing it.
        assert_eq!(lemmas("fuimos"), vec!["ir"]);

        // Auxiliaries the extension's surface list also misses, but whose
        // every lemma IS a stopword — dropped here, so glossing them would
        // create permanently-labelled dead ends. The fork's
        // SPANISH_AUXILIARY_FORMS list is generated from exactly this set.
        for aux in ["estuvieron", "seré"] {
            assert!(
                lemmas(aux).is_empty(),
                "{aux} is an auxiliary conjugation and must not be reportable"
            );
        }
    }

    #[test]
    fn en_analyzer_reports_content_words_and_filters_function_words() {
        let tokens = EnAnalyzer.reportable_lemmas("The quick fox is running through the garden");
        let surfaces: Vec<&str> = tokens.iter().map(|t| t.surface.as_str()).collect();
        assert_eq!(surfaces, vec!["quick", "fox", "running", "garden"]);
        assert!(tokens.iter().all(|t| t.pos == "content"));
        assert_eq!(tokens[2].lemma, "running"); // lowercase surface as lemma
    }

    #[test]
    fn en_registry_builds_lazily() {
        let reg = AnalyzerRegistry::new();
        assert_eq!(reg.get("en").map(|a| a.lang()), Some("en"));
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
