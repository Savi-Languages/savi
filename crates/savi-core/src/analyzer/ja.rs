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
        Ok(Self {
            tokenizer: Tokenizer::new(segmenter),
        })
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
                let get = |i: usize| {
                    details.get(i).map(String::as_str).unwrap_or("*")
                };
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
