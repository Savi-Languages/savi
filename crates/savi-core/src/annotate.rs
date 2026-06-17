//! Per-token line annotation for furigana + word-status coloring.
//!
//! Tokenizes a subtitle line with the language analyzer and attaches, per
//! token: a hiragana furigana reading (only when the surface contains kanji,
//! since kana-only tokens read themselves), and the dictionary lemma (only for
//! reportable content words, so the daemon can join it to a learning bucket
//! for coloring). Pure given an analyzer — the bucket join lives in the daemon,
//! which owns the store.

use crate::analyzer::Analyzer;

/// One token of an annotated line.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotatedToken {
    /// Surface text exactly as it appears in the line.
    pub text: String,
    /// Hiragana furigana reading — `Some` only when `text` contains kanji and
    /// the analyzer supplied a reading. `None` for kana-only/punctuation.
    pub reading: Option<String>,
    /// Dictionary form — `Some` only for reportable content words (the daemon
    /// joins this to a learning bucket).
    pub lemma: Option<String>,
}

/// Tokenize `text` with `analyzer`, attaching a furigana reading and (for
/// content words) the lemma to each token, in surface order.
pub fn annotate_line(analyzer: &dyn Analyzer, text: &str) -> Vec<AnnotatedToken> {
    analyzer
        .analyze(text)
        .into_iter()
        .map(|t| {
            // Furigana only helps over kanji; a kana word reads itself.
            let reading = if contains_kanji(&t.surface) {
                t.reading.as_deref().map(kata_to_hira)
            } else {
                None
            };
            let lemma = t.is_reportable().then(|| t.lemma.clone());
            AnnotatedToken { text: t.surface, reading, lemma }
        })
        .collect()
}

/// True if `s` contains a CJK ideograph (kanji) — the only case furigana
/// helps. Covers the common block, Extension A, and compatibility ideographs.
pub fn contains_kanji(s: &str) -> bool {
    s.chars().any(|c| {
        matches!(c,
            '\u{4E00}'..='\u{9FFF}'
            | '\u{3400}'..='\u{4DBF}'
            | '\u{F900}'..='\u{FAFF}'
        )
    })
}

/// Convert katakana (IPADIC readings come back in katakana) to hiragana for
/// furigana display. The long-vowel mark `ー` and any non-katakana characters
/// pass through unchanged.
pub fn kata_to_hira(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            // U+30A1..=U+30F6 are the katakana with hiragana counterparts,
            // exactly 0x60 above their hiragana (U+3041..=U+3096).
            '\u{30A1}'..='\u{30F6}' => char::from_u32(c as u32 - 0x60).unwrap_or(c),
            other => other,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kata_to_hira_maps_katakana_and_passes_marks_through() {
        assert_eq!(kata_to_hira("モクヒ"), "もくひ");
        assert_eq!(kata_to_hira("タベル"), "たべる");
        // Long-vowel mark and ASCII survive.
        assert_eq!(kata_to_hira("ラーメン"), "らーめん");
        assert_eq!(kata_to_hira("ABC！"), "ABC！");
        assert_eq!(kata_to_hira(""), "");
    }

    #[test]
    fn contains_kanji_detects_ideographs_only() {
        assert!(contains_kanji("食べる"));
        assert!(contains_kanji("黙秘"));
        assert!(!contains_kanji("たべる"));
        assert!(!contains_kanji("ラーメン"));
        assert!(!contains_kanji("！？ ABC"));
        assert!(!contains_kanji(""));
    }
}

#[cfg(all(test, feature = "ja"))]
mod ja_tests {
    use super::*;
    use crate::analyzer::JaAnalyzer;

    fn analyzer() -> JaAnalyzer {
        JaAnalyzer::new().expect("embedded IPADIC loads")
    }

    fn find<'a>(tokens: &'a [AnnotatedToken], text: &str) -> &'a AnnotatedToken {
        tokens.iter().find(|t| t.text == text).unwrap_or_else(|| panic!("token {text:?} not found"))
    }

    #[test]
    fn kanji_tokens_get_hiragana_readings_kana_tokens_do_not() {
        let a = analyzer();
        let tokens = annotate_line(&a, "黙秘を続けています");
        // Kanji noun → hiragana furigana + lemma (reportable content word).
        let mokuhi = find(&tokens, "黙秘");
        assert_eq!(mokuhi.reading.as_deref(), Some("もくひ"));
        assert_eq!(mokuhi.lemma.as_deref(), Some("黙秘"));
        // Particle を → no reading (kana), no lemma (function word).
        let wo = find(&tokens, "を");
        assert_eq!(wo.reading, None);
        assert_eq!(wo.lemma, None);
    }

    #[test]
    fn content_verb_carries_its_lemma_for_bucket_lookup() {
        let a = analyzer();
        let tokens = annotate_line(&a, "ラーメンを食べた");
        // 食べ (kanji+okurigana) → furigana over the whole token + lemma 食べる.
        let taberu = tokens.iter().find(|t| t.text.starts_with('食')).expect("食 token");
        assert!(taberu.reading.is_some(), "kanji token should carry a reading");
        assert_eq!(taberu.lemma.as_deref(), Some("食べる"));
        // ラーメン is katakana (no kanji) → no furigana; it's a noun, so it
        // still carries a lemma for coloring.
        let ramen = find(&tokens, "ラーメン");
        assert_eq!(ramen.reading, None);
        assert_eq!(ramen.lemma.as_deref(), Some("ラーメン"));
    }

    #[test]
    fn surfaces_concatenate_back_to_the_line() {
        let a = analyzer();
        let line = "容疑者は黙秘を続けています";
        let joined: String = annotate_line(&a, line).into_iter().map(|t| t.text).collect();
        assert_eq!(joined, line, "rendering tokens in order reproduces the line");
    }
}
