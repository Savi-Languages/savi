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
    "a", "about", "after", "all", "also", "am", "an", "and", "any", "are",
    "as", "at", "be", "because", "been", "before", "being", "but", "by", "can",
    "could", "did", "do", "does", "doing", "down", "for", "from", "had", "has",
    "have", "having", "he", "her", "here", "hers", "him", "his", "how", "i",
    "if", "in", "into", "is", "it", "its", "just", "me", "mine", "more",
    "most", "my", "no", "not", "now", "of", "off", "on", "only", "or", "other",
    "our", "ours", "out", "over", "own", "she", "should", "so", "some", "such",
    "than", "that", "the", "their", "theirs", "them", "then", "there", "these",
    "they", "this", "those", "through", "to", "too", "under", "until", "up",
    "very", "was", "we", "were", "what", "when", "where", "which", "while",
    "who", "whom", "why", "will", "with", "would", "you", "your", "yours",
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
                let noise = lemma.chars().count() < 2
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
