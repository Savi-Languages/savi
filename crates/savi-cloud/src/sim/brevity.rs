//! The brevity gate. Ported from `packages/ui/src/lib/chat/brevity.ts`.
//!
//! The aviation sim's failure mode is a GM that writes a paragraph where
//! four words would do, and its only defence is prose ("if you've written
//! more than ~40 words, cut it"). Asking is not a mechanism: it drifts long
//! over a session, exactly when the learner is most tired of reading.
//!
//! So brevity is enforced in three ordered layers, and the prompt rule is
//! the LAST of them:
//!   1. `measure` rejects an over-budget reply and the caller retries once
//!      with a stricter instruction;
//!   2. `truncate_at_sentence` guarantees the budget regardless;
//!   3. the prompt asks nicely.
//!
//! There used to be a layer above these — a tight `max_tokens` that made a
//! monologue "physically impossible". It is gone, because it never worked
//! the way that claim assumed. On a reasoning model `max_tokens` bounds
//! thinking AND answer, so a tight ceiling does not shorten a reply; it
//! deletes it outright whenever the model thinks for longer than usual
//! (measured in the field: an empty answer about one turn in five). Only
//! the layers that MEASURE the reply are model-independent.

/// The scripts that have no inter-word spaces, so a word count is
/// meaningless for them and characters are counted instead.
fn is_cjk_char(c: char) -> bool {
    // Han, Hiragana, Katakana, Hangul — the four scripts the TS names as
    // `\p{Script=...}`, and these are the SCRIPT ranges, not the blocks.
    // The difference is not pedantry: `ー` (U+30FC, the prolonged sound
    // mark) sits in the Katakana block but has Script=Common, so the TS
    // does not count it. Counting the block instead made
    // "パスポートを見せてください。" measure 13 where the TS says 12 —
    // caught by porting the TS's own string rather than inventing one.
    matches!(c as u32,
        0x3400..=0x4DBF      // Han: CJK ext A
        | 0x4E00..=0x9FFF    // Han: CJK unified
        | 0xF900..=0xFAFF    // Han: compatibility ideographs
        | 0x20000..=0x2A6DF  // Han: CJK ext B
        | 0x3041..=0x3096    // Hiragana (U+3099-309C are not Hiragana)
        | 0x309D..=0x309F
        | 0x30A1..=0x30FA    // Katakana (U+30A0/30FB/30FC are Common)
        | 0x30FD..=0x30FF
        | 0x31F0..=0x31FF    // Katakana phonetic extensions
        | 0xAC00..=0xD7A3    // Hangul syllables
        | 0x1100..=0x11FF) // Hangul jamo
}

const CJK_LANGS: &[&str] = &["ja", "zh", "ko", "yue"];

fn is_cjk(lang: &str) -> bool {
    let base = lang
        .split(['-', '_'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    CJK_LANGS.contains(&base.as_str())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BeatBudget {
    pub max_sentences: usize,
    /// For space-delimited languages.
    pub max_words: usize,
    /// For CJK, where a whole paragraph is one "word". 50 English words is
    /// roughly 100 Japanese characters — dramatically denser per
    /// character, so the two limits are not convertible and both are
    /// stated.
    pub max_cjk_chars: usize,
}

pub const BEAT_BUDGET: BeatBudget = BeatBudget {
    max_sentences: 2,
    max_words: 50,
    max_cjk_chars: 100,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unit {
    Words,
    Chars,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Measure {
    /// Words for a space-delimited language, characters for CJK.
    pub units: usize,
    pub sentences: usize,
    /// Which limit `units` should be read against.
    pub unit: Unit,
}

/// A closing quote or bracket that belongs to the sentence it follows.
fn is_closer(c: char) -> bool {
    matches!(c, '"' | '\'' | '\u{201d}' | '\u{2019}' | ')' | ']')
}

/// Split into sentences.
///
/// Two rules, because the two writing systems give different evidence:
///
/// - **CJK** has no inter-word spaces, so a terminator is the ONLY boundary
///   signal and `。` always ends a sentence.
/// - **Space-delimited** text splits on `.!?` followed by whitespace,
///   EXCEPT when the dot is part of an ellipsis — a `.` preceded by another
///   `.` is never a boundary, which keeps "Bueno... no sé." one sentence.
///   Matching on the ellipsis itself rather than on "is the next word
///   lowercase" matters: the latter also swallows a real boundary before any
///   lowercase-initial sentence.
///
/// Spanish opening `¿`/`¡` are not terminators; only their closing partners
/// are, which the ASCII set already covers.
///
/// The TS does this with a `String.split` on a lookbehind. Written out as a
/// scan here rather than translated: the pattern is four assertions deep,
/// and a regex that is nearly right would be a silently different splitter.
pub fn sentences_of(text: &str, lang: &str) -> Vec<String> {
    let t = text.trim();
    if t.is_empty() {
        return vec![];
    }
    let chars: Vec<char> = t.chars().collect();
    let cjk = is_cjk(lang);
    let mut out: Vec<String> = Vec::new();
    let mut piece = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        piece.push(c);
        i += 1;
        let terminator = if cjk {
            matches!(c, '。' | '！' | '？')
        } else {
            matches!(c, '.' | '!' | '?')
        };
        if !terminator {
            continue;
        }
        // An ellipsis is not a boundary: `.` preceded by another `.`.
        if !cjk && c == '.' && i >= 2 && chars[i - 2] == '.' {
            continue;
        }
        // A run of CJK terminators ends together: `？！` is one boundary.
        if cjk {
            while i < chars.len() && matches!(chars[i], '。' | '！' | '？') {
                piece.push(chars[i]);
                i += 1;
            }
        } else if i < chars.len() && chars[i] == '.' {
            // The start of an ellipsis, not the end of a sentence.
            continue;
        }
        // One optional closing quote or bracket stays with its sentence.
        if i < chars.len() && is_closer(chars[i]) {
            piece.push(chars[i]);
            i += 1;
        }
        // Space-delimited text needs whitespace after the terminator to
        // call it a boundary; CJK does not, having none.
        if !cjk && !chars.get(i).is_some_and(|c| c.is_whitespace()) {
            continue;
        }
        let done = piece.trim();
        if !done.is_empty() {
            out.push(done.to_string());
        }
        piece.clear();
    }
    let tail = piece.trim();
    if !tail.is_empty() {
        out.push(tail.to_string());
    }
    out
}

pub fn measure(text: &str, lang: &str) -> Measure {
    let sentences = sentences_of(text, lang).len();
    if is_cjk(lang) {
        // Count only script characters: spaces and punctuation are not
        // effort.
        let units = text.chars().filter(|c| is_cjk_char(*c)).count();
        return Measure {
            units,
            sentences,
            unit: Unit::Chars,
        };
    }
    let t = text.trim();
    let units = if t.is_empty() {
        0
    } else {
        t.split_whitespace().count()
    };
    Measure {
        units,
        sentences,
        unit: Unit::Words,
    }
}

pub fn limit_for(lang: &str, budget: BeatBudget) -> usize {
    if is_cjk(lang) {
        budget.max_cjk_chars
    } else {
        budget.max_words
    }
}

pub fn within_budget(text: &str, lang: &str, budget: BeatBudget) -> bool {
    let m = measure(text, lang);
    m.units <= limit_for(lang, budget) && m.sentences <= budget.max_sentences
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Truncation {
    pub text: String,
    /// Something was dropped — worth a log line, since a beat that keeps
    /// hitting this means the prompt is losing, not the model.
    pub truncated: bool,
}

/// Cut to the budget on a SENTENCE boundary, never mid-word.
///
/// A fragment ending "and then the officer—" reads as a bug to the learner
/// and as an unfinished thought to the next turn's model. If even the FIRST
/// sentence is over budget it is kept whole anyway: one long sentence is a
/// worse-than-ideal beat, where half a sentence is a broken one.
pub fn truncate_at_sentence(
    text: &str,
    lang: &str,
    budget: BeatBudget,
) -> Truncation {
    if within_budget(text, lang, budget) {
        return Truncation {
            text: text.trim().to_string(),
            truncated: false,
        };
    }
    let limit = limit_for(lang, budget);
    let sentences = sentences_of(text, lang);
    let mut kept: Vec<&str> = Vec::new();
    for s in &sentences {
        if kept.len() >= budget.max_sentences {
            break;
        }
        let mut next = kept.clone();
        next.push(s);
        if !kept.is_empty() && measure(&next.join(" "), lang).units > limit {
            break;
        }
        kept.push(s);
    }
    let out = if !kept.is_empty() {
        kept.join(" ")
    } else {
        sentences
            .first()
            .cloned()
            .unwrap_or_else(|| text.to_string())
    };
    let out = out.trim().to_string();
    Truncation {
        truncated: out != text.trim(),
        text: out,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Ported from `brevity.test.ts`, including the CJK cases, because the
    // sentence splitter is written differently here and "nearly right" is
    // indistinguishable from right until a beat is cut in the wrong place.

    #[test]
    fn splits_on_terminators() {
        assert_eq!(
            sentences_of("Hola. ¿Qué tal? Bien!", "es"),
            ["Hola.", "¿Qué tal?", "Bien!"]
        );
    }

    #[test]
    fn does_not_split_an_ellipsis_into_three() {
        assert_eq!(sentences_of("Bueno... no sé.", "es"), ["Bueno... no sé."]);
    }

    #[test]
    fn an_opening_question_mark_is_not_a_terminator() {
        assert_eq!(sentences_of("¿Tiene equipaje?", "es").len(), 1);
    }

    #[test]
    fn splits_japanese_on_the_ideographic_stop() {
        assert_eq!(
            sentences_of("はい。わかりました。", "ja"),
            ["はい。", "わかりました。"]
        );
    }

    #[test]
    fn keeps_a_closing_quote_with_its_sentence() {
        assert_eq!(
            sentences_of("Dijo \"hola.\" Se fue.", "es"),
            ["Dijo \"hola.\"", "Se fue."]
        );
    }

    #[test]
    fn is_empty_for_blank_text() {
        assert!(sentences_of("   ", "es").is_empty());
    }

    #[test]
    fn counts_words_for_a_space_delimited_language() {
        let m = measure("Buenos días, ¿tiene su pasaporte?", "es");
        assert_eq!(m.unit, Unit::Words);
        assert_eq!(m.units, 5);
        assert_eq!(m.sentences, 1);
    }

    #[test]
    fn counts_characters_for_japanese() {
        // The reason this branch exists: a whole Japanese paragraph is one
        // whitespace token, so a word count would wave any length through.
        // This is the TS's own string, and it is 12 rather than 13 because
        // the `ー` is Script=Common.
        let m = measure("パスポートを見せてください。", "ja");
        assert_eq!(m.unit, Unit::Chars);
        // Punctuation is not effort.
        assert_eq!(m.units, 12);
    }

    #[test]
    fn handles_a_regional_tag() {
        assert_eq!(measure("はい", "ja-JP").unit, Unit::Chars);
        assert_eq!(measure("hola", "es-AR").unit, Unit::Words);
    }

    #[test]
    fn accepts_a_short_two_sentence_beat() {
        assert!(within_budget(
            "Buenos días. ¿Su pasaporte?",
            "es",
            BEAT_BUDGET
        ));
    }

    #[test]
    fn rejects_three_sentences_even_when_short() {
        assert!(!within_budget("Hola. Sí. Claro.", "es", BEAT_BUDGET));
    }

    #[test]
    fn rejects_a_long_single_sentence() {
        let long = format!("{}.", "palabra ".repeat(60));
        assert!(!within_budget(&long, "es", BEAT_BUDGET));
    }

    #[test]
    fn rejects_a_long_japanese_line() {
        let long = "あ".repeat(BEAT_BUDGET.max_cjk_chars + 1);
        assert!(!within_budget(&long, "ja", BEAT_BUDGET));
    }

    #[test]
    fn leaves_a_within_budget_beat_untouched() {
        let r = truncate_at_sentence("Hola. Sí.", "es", BEAT_BUDGET);
        assert_eq!(
            r,
            Truncation {
                text: "Hola. Sí.".into(),
                truncated: false
            }
        );
    }

    #[test]
    fn drops_the_third_sentence() {
        let r = truncate_at_sentence("Hola. Sí. Claro.", "es", BEAT_BUDGET);
        assert_eq!(r.text, "Hola. Sí.");
        assert!(r.truncated);
    }

    #[test]
    fn never_cuts_mid_word() {
        // 45 words + 10 words = 55, over the 50-word limit, so the second
        // sentence has to go — on the boundary, not mid-word. The counts
        // are the TS's: my own invented pair summed to 45 and was within
        // budget, so it asserted truncation that correctly never happened.
        let first = format!("{}.", "palabra ".repeat(45).trim_end());
        let text = format!("{first} {}.", "otra ".repeat(10).trim_end());
        let r = truncate_at_sentence(&text, "es", BEAT_BUDGET);
        assert!(r.truncated);
        assert_eq!(r.text, first);
        assert!(r.text.ends_with('.'));
        assert!(!r.text.ends_with("palab"));
    }

    #[test]
    fn keeps_one_over_long_sentence_whole() {
        // One long sentence is a worse-than-ideal beat; half a sentence is
        // a broken one.
        let one_long = format!("{}.", "palabra ".repeat(80).trim_end());
        let r = truncate_at_sentence(&one_long, "es", BEAT_BUDGET);
        assert_eq!(r.text, one_long);
        // Reported as truncated=false: nothing was dropped, the budget
        // simply lost.
        assert!(!r.truncated);
    }

    #[test]
    fn truncates_japanese_on_the_stop() {
        let text = format!("{}。{}。", "あ".repeat(80), "い".repeat(80));
        let r = truncate_at_sentence(&text, "ja", BEAT_BUDGET);
        assert!(r.truncated);
        assert!(r.text.ends_with('。'));
    }
}
