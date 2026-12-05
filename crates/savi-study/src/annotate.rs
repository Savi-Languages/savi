//! Per-token line annotation for furigana + word-status coloring.
//!
//! Tokenizes a subtitle line with the language analyzer and attaches, per
//! token: a hiragana furigana reading (only when the surface contains kanji,
//! since kana-only tokens read themselves), and the dictionary lemma (only for
//! reportable content words, so the daemon can join it to a learning bucket
//! for coloring). Pure given an analyzer — the bucket join lives in the daemon,
//! which owns the store.

use savi_core::analyzer::Analyzer;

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
///
/// Guarantees the surfaces **concatenate back to `text` exactly**: the analyzer
/// drops characters it treats as delimiters (Japanese subtitles use spaces at
/// phrase boundaries, e.g. `…かなと 思うんです`), so any input skipped between
/// two tokens is re-emitted as an inert "gap" token (no reading, no lemma).
/// That invariant is what lets a caller map a character offset — a cursor
/// position, a hover-highlight span — onto the correct token; without it every
/// word after a dropped space is off by one.
pub fn annotate_line(
    analyzer: &dyn Analyzer,
    text: &str,
) -> Vec<AnnotatedToken> {
    let chunks: Vec<RawChunk> = analyzer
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
            RawChunk {
                surface: t.surface,
                reading,
                lemma,
            }
        })
        .collect();
    // The analyzer's surfaces are substrings of `text` in order, so they always
    // reconcile; the fallback only guards the impossible case.
    reconcile_surfaces(text, chunks.clone()).unwrap_or_else(|| {
        chunks.into_iter().map(RawChunk::into_token).collect()
    })
}

/// A pre-validation segmentation chunk: a surface plus its already-resolved
/// reading + lemma. Both `annotate_line` (from the analyzer) and the AI line
/// segmenter produce these; [`reconcile_surfaces`] is the shared gate that
/// validates they reproduce the line, splicing dropped delimiters as gap
/// tokens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawChunk {
    pub surface: String,
    pub reading: Option<String>,
    pub lemma: Option<String>,
}

impl RawChunk {
    fn into_token(self) -> AnnotatedToken {
        AnnotatedToken {
            text: self.surface,
            reading: self.reading,
            lemma: self.lemma,
        }
    }
}

/// Validate that `chunks`' surfaces reconstruct `text` in order, splicing any
/// delimiter the chunking dropped (a phrase-boundary space the analyzer skips)
/// back in as an inert gap token — exactly as [`annotate_line`] does for the
/// analyzer. `None` when a surface is empty or can't be found at/after the
/// running cursor: the chunks don't reconcile with the line (a reorder, or a
/// dropped / added / hallucinated character), and the caller should fall back
/// to rule-based tokens. This is THE offset-invariant gate for AI segmentation.
pub fn reconcile_surfaces(
    text: &str,
    chunks: Vec<RawChunk>,
) -> Option<Vec<AnnotatedToken>> {
    let mut out = Vec::with_capacity(chunks.len() + 1);
    let mut cursor = 0; // bytes of `text` accounted for so far
    for chunk in chunks {
        if chunk.surface.is_empty() {
            return None;
        }
        let rel = text
            .get(cursor..)
            .and_then(|rest| rest.find(&chunk.surface))?;
        if rel > 0 {
            out.push(gap_token(&text[cursor..cursor + rel]));
        }
        cursor += rel + chunk.surface.len();
        out.push(chunk.into_token());
    }
    // Trailing input the chunks dropped (e.g. a final space or punctuation).
    if let Some(rest) = text.get(cursor..) {
        if !rest.is_empty() {
            out.push(gap_token(rest));
        }
    }
    Some(out)
}

/// An inert filler token for input the analyzer skipped (whitespace between
/// phrases). Carries no reading or lemma, so it never colors, never gets
/// furigana, and never resolves a dictionary entry — it only holds the line's
/// shape together so offsets stay aligned.
fn gap_token(text: &str) -> AnnotatedToken {
    AnnotatedToken {
        text: text.to_string(),
        reading: None,
        lemma: None,
    }
}

/// For a failed model split, return only the surfaces that can be restored
/// from the caption without moving a word boundary. Offsets are UTF-8 bytes.
pub(crate) fn caption_substitutions<'a>(
    line: &str,
    surfaces: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<(usize, std::ops::Range<usize>)>, (usize, usize)> {
    let mut changes = Vec::new();
    let budget = line.chars().filter(|c| c.is_alphanumeric()).count() / 5;
    let mut cursor = 0;
    let mut count = 0;
    for (index, surface) in surfaces.into_iter().enumerate() {
        count = index + 1;
        if surface.is_empty() {
            return Err((index, cursor));
        }
        // Captioning models often omit spaces or punctuation between words.
        // Preserve a delimiter the model included in its own surface.
        while !line[cursor..].starts_with(surface) {
            match line[cursor..].chars().next() {
                Some(c) if caption_separator(c) => cursor += c.len_utf8(),
                _ => break,
            }
        }
        if line[cursor..].starts_with(surface) {
            cursor += surface.len();
            continue;
        }
        // A surface found elsewhere could be a reordered chunk.
        if changes.len() >= budget || line.contains(surface) {
            return Err((index, cursor));
        }
        let width = substitution_width(&line[cursor..], surface)
            .ok_or((index, cursor))?;
        changes.push((index, cursor..cursor + width));
        cursor += width;
    }
    if !line[cursor..].chars().all(caption_separator) {
        return Err((count, cursor));
    }
    Ok(changes)
}

fn caption_separator(c: char) -> bool {
    c.is_whitespace()
        || c.is_ascii_punctuation()
        || "、。！？・…「」『』（）【】".contains(c)
}

fn substitution_width(caption: &str, surface: &str) -> Option<usize> {
    let mut source = caption.chars();
    let mut difference = None;
    let mut length = 0;
    let mut bytes = 0;
    for model in surface.chars() {
        let original = source.next()?;
        length += 1;
        bytes += original.len_utf8();
        if original != model {
            if difference.is_some() {
                return None;
            }
            difference = Some((original, model));
        }
    }
    let (original, model) = difference?;
    let kana =
        |c| matches!(c, '\u{3041}'..='\u{3096}' | '\u{30a1}'..='\u{30fa}');
    let japanese = |c| kana(c) || is_kanji(c);
    if !japanese(original) || !japanese(model) {
        return None;
    }
    // A short surface needs stronger evidence: a mixed kana/kanji spelling
    // such as caption 是ひ for 是非. Keep distinct short words like でも / です
    // separate. Longer chunks retain at least four matching characters.
    (length >= 5 || (length >= 2 && kana(original) != kana(model)))
        .then_some(bytes)
}

/// True if `s` contains a CJK ideograph (kanji) — the only case furigana
/// helps. Covers the common block, Extension A, and compatibility ideographs.
pub fn contains_kanji(s: &str) -> bool {
    s.chars().any(is_kanji)
}

fn is_kanji(c: char) -> bool {
    matches!(c,
        '\u{4E00}'..='\u{9FFF}'
        | '\u{3400}'..='\u{4DBF}'
        | '\u{F900}'..='\u{FAFF}'
    )
}

/// Convert katakana (IPADIC readings come back in katakana) to hiragana for
/// furigana display. The long-vowel mark `ー` and any non-katakana characters
/// pass through unchanged.
pub fn kata_to_hira(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            // U+30A1..=U+30F6 are the katakana with hiragana counterparts,
            // exactly 0x60 above their hiragana (U+3041..=U+3096).
            '\u{30A1}'..='\u{30F6}' => {
                char::from_u32(c as u32 - 0x60).unwrap_or(c)
            }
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

    fn chunk(surface: &str) -> RawChunk {
        RawChunk {
            surface: surface.into(),
            reading: None,
            lemma: None,
        }
    }

    #[test]
    fn caption_repairs_keep_source_spelling_and_byte_boundaries() {
        let line = "本日は 是ひ、お試しください。";
        let changes =
            caption_substitutions(line, ["本日は", "是非", "お試しください"])
                .unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].0, 1);
        assert_eq!(&line[changes[0].1.clone()], "是ひ");
    }

    #[test]
    fn caption_repairs_reject_changes_of_length_order_or_word() {
        let line = "本日は是ひお試しください";
        for surface in ["是", "是非に", "是ひに", "別物", "是X", ""] {
            assert!(
                caption_substitutions(
                    line,
                    ["本日は", surface, "お試しください"]
                )
                .is_err(),
                "unexpected match for {surface}"
            );
        }
        assert!(caption_substitutions(
            line,
            ["お試しください", "是非", "本日は"]
        )
        .is_err());
        assert!(caption_substitutions("本でも", ["本", "です"]).is_err());
    }

    #[test]
    fn reconcile_accepts_chunks_that_concatenate() {
        let out =
            reconcile_surfaces("でもね", vec![chunk("でも"), chunk("ね")])
                .expect("reconciles");
        assert_eq!(out.len(), 2);
        let joined: String = out.iter().map(|t| t.text.clone()).collect();
        assert_eq!(joined, "でもね");
    }

    #[test]
    fn reconcile_splices_a_dropped_space_as_a_gap() {
        // A chunking that omits a phrase-boundary space still reconciles, with
        // the space re-emitted as an inert gap token (no reading, no lemma) —
        // so the surfaces still reproduce the line and offsets stay aligned.
        let out =
            reconcile_surfaces("本 でも", vec![chunk("本"), chunk("でも")])
                .expect("reconciles");
        let joined: String = out.iter().map(|t| t.text.clone()).collect();
        assert_eq!(joined, "本 でも");
        let space = out
            .iter()
            .find(|t| t.text == " ")
            .expect("gap token for the space");
        assert_eq!(space.reading, None);
        assert_eq!(space.lemma, None);
    }

    #[test]
    fn reconcile_rejects_missing_reordered_or_empty_surfaces() {
        // Hallucinated surface (です isn't in the line) → reject.
        assert!(
            reconcile_surfaces("本でも", vec![chunk("本"), chunk("です")])
                .is_none()
        );
        // Reordered (本 after でも) → the second find-after-cursor fails.
        assert!(
            reconcile_surfaces("本でも", vec![chunk("でも"), chunk("本")])
                .is_none()
        );
        // Empty surface → reject (never advances).
        assert!(reconcile_surfaces("本", vec![chunk("")]).is_none());
    }
}

#[cfg(test)]
mod ja_tests {
    use super::*;
    use savi_core::analyzer::JaAnalyzer;

    fn analyzer() -> JaAnalyzer {
        JaAnalyzer::new().expect("embedded IPADIC loads")
    }

    fn find<'a>(
        tokens: &'a [AnnotatedToken],
        text: &str,
    ) -> &'a AnnotatedToken {
        tokens
            .iter()
            .find(|t| t.text == text)
            .unwrap_or_else(|| panic!("token {text:?} not found"))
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
        let taberu = tokens
            .iter()
            .find(|t| t.text.starts_with('食'))
            .expect("食 token");
        assert!(
            taberu.reading.is_some(),
            "kanji token should carry a reading"
        );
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
        let joined: String = annotate_line(&a, line)
            .into_iter()
            .map(|t| t.text)
            .collect();
        assert_eq!(
            joined, line,
            "rendering tokens in order reproduces the line"
        );
    }

    #[test]
    fn internal_spaces_survive_as_gap_tokens_so_offsets_stay_aligned() {
        let a = analyzer();
        // A real Netflix line with a phrase-boundary space the analyzer drops.
        let line = "変形性関節症なんじゃないかなと 思うんです";
        let tokens = annotate_line(&a, line);

        // The whole point: surfaces still reproduce the line, space and all.
        let joined: String = tokens.iter().map(|t| t.text.clone()).collect();
        assert_eq!(joined, line, "the space is preserved, not dropped");

        // The space is an inert gap — no furigana, no lemma, so it never
        // colors or resolves a definition.
        let space = tokens
            .iter()
            .find(|t| t.text == " ")
            .expect("space gap token");
        assert_eq!(space.reading, None);
        assert_eq!(space.lemma, None);

        // The content word right after the gap still parses with its lemma.
        let omou = tokens
            .iter()
            .find(|t| t.text == "思う")
            .expect("思う token");
        assert_eq!(omou.lemma.as_deref(), Some("思う"));
    }
}
