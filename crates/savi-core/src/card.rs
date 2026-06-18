//! Build an Anki card (front/back HTML) from a mined word + its sentence.
//!
//! Pure and dependency-light: the daemon projects its dictionary entries
//! (and optional kanji breakdown / AI enrichment) into the small input types
//! here, so this module compiles and unit-tests without the `dict`/`ja`
//! features or their embedded datasets. The result is a *recognition* card —
//! the subtitle line (with the mined word bolded) on the front, and the
//! reading + glosses + kanji breakdown + optional AI notes + line audio on
//! the back.
//!
//! The enhancement layers (kanji breakdown — Lesson 6; AI enrichment —
//! Lesson 2) are pure additions: an empty `kanji` slice or a `None`
//! enrichment simply renders fewer sections. A card is always valid from the
//! offline dictionary alone, so nothing here ever hard-depends on a network
//! call.

/// One sense (meaning group) projected from a dictionary entry.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CardSense {
    pub pos: Vec<String>,
    pub glosses: Vec<String>,
}

/// A dictionary entry projected for the card.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CardEntry {
    pub kanji: Vec<String>,
    pub readings: Vec<String>,
    pub senses: Vec<CardSense>,
}

/// One kanji's breakdown (Lesson 6 — RTK keyword / components / mnemonic).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardKanji {
    pub ch: char,
    pub keyword: String,
    pub components: Vec<String>,
    pub story: Option<String>,
}

/// One AI-generated example sentence.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct CardExample {
    pub jp: String,
    pub en: String,
}

/// Optional AI enrichment (Lesson 2). Every field is optional so a partial or
/// absent enrichment still yields a valid card. Serializable so the daemon can
/// cache it on disk by content hash.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct CardEnrichment {
    /// How the word is used *in this sentence* (vs the bare dictionary gloss).
    #[serde(default)]
    pub contextual_meaning: Option<String>,
    /// Natural-language translation of the whole sentence.
    #[serde(default)]
    pub sentence_translation: Option<String>,
    #[serde(default)]
    pub examples: Vec<CardExample>,
}

/// Everything needed to render one card. Borrowed — the daemon owns the data.
pub struct CardInput<'a> {
    /// Headword (dictionary form / lemma) shown on the back.
    pub term: &'a str,
    /// The inflected surface to bold inside the sentence. Falls back to
    /// [`CardInput::term`] when `None`.
    pub surface: Option<&'a str>,
    pub reading: Option<&'a str>,
    /// The full subtitle line the word was mined from.
    pub sentence: &'a str,
    pub entries: &'a [CardEntry],
    pub kanji: &'a [CardKanji],
    pub enrichment: Option<&'a CardEnrichment>,
    /// Anki media filename (already stored via `storeMediaFile`), rendered as
    /// a `[sound:...]` directive on the back. `None` when no episode audio was
    /// available (the card is then text-only — graceful degradation).
    pub audio_filename: Option<&'a str>,
}

/// A built card: the two Anki fields plus tags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub front: String,
    pub back: String,
    pub tags: Vec<String>,
}

/// Render `input` into front/back HTML. Never fails: missing pieces (no
/// dictionary entry, no kanji, no audio) just render fewer sections.
pub fn build_card(input: &CardInput) -> Card {
    let front = render_front(input);
    let back = render_back(input);
    Card { front, back, tags: vec!["savi".to_string()] }
}

fn render_front(input: &CardInput) -> String {
    let surface = input.surface.unwrap_or(input.term);
    format!(
        "<div class=\"savi-sentence\">{}</div>",
        bold_occurrence(input.sentence, surface)
    )
}

fn render_back(input: &CardInput) -> String {
    let mut out = String::new();

    // Headword + reading.
    out.push_str("<div class=\"savi-head\"><span class=\"savi-term\">");
    out.push_str(&escape_html(input.term));
    out.push_str("</span>");
    if let Some(reading) = input.reading.filter(|r| !r.is_empty() && *r != input.term) {
        out.push_str(" <span class=\"savi-reading\">");
        out.push_str(&escape_html(reading));
        out.push_str("</span>");
    }
    out.push_str("</div>");

    // Glosses — one ordered list per entry (cap at 2 entries, 4 senses each).
    for entry in input.entries.iter().take(2) {
        let mut items = String::new();
        for sense in entry.senses.iter().take(4) {
            if sense.glosses.is_empty() {
                continue;
            }
            items.push_str("<li>");
            if let Some(pos) = sense.pos.first() {
                items.push_str("<span class=\"savi-pos\">");
                items.push_str(&escape_html(pos));
                items.push_str("</span> ");
            }
            items.push_str(&escape_html(&sense.glosses.join("; ")));
            items.push_str("</li>");
        }
        if !items.is_empty() {
            out.push_str("<ol class=\"savi-senses\">");
            out.push_str(&items);
            out.push_str("</ol>");
        }
    }

    // Kanji breakdown (Lesson 6).
    if !input.kanji.is_empty() {
        out.push_str("<div class=\"savi-kanji\">");
        for k in input.kanji {
            out.push_str("<div class=\"savi-kanji-row\"><span class=\"savi-kanji-char\">");
            out.push_str(&escape_html(&k.ch.to_string()));
            out.push_str("</span> <span class=\"savi-kanji-kw\">");
            out.push_str(&escape_html(&k.keyword));
            out.push_str("</span>");
            if !k.components.is_empty() {
                out.push_str(" <span class=\"savi-kanji-comp\">(");
                out.push_str(&escape_html(&k.components.join(", ")));
                out.push_str(")</span>");
            }
            out.push_str("</div>");
            if let Some(story) = k.story.as_deref().filter(|s| !s.is_empty()) {
                out.push_str("<div class=\"savi-kanji-story\">");
                out.push_str(&escape_html(story));
                out.push_str("</div>");
            }
        }
        out.push_str("</div>");
    }

    // AI enrichment (Lesson 2).
    if let Some(enrich) = input.enrichment {
        if let Some(ctx) = enrich.contextual_meaning.as_deref().filter(|s| !s.is_empty()) {
            out.push_str("<div class=\"savi-ai savi-context\"><b>In context:</b> ");
            out.push_str(&escape_html(ctx));
            out.push_str("</div>");
        }
        if let Some(tr) = enrich.sentence_translation.as_deref().filter(|s| !s.is_empty()) {
            out.push_str("<div class=\"savi-ai savi-translation\">");
            out.push_str(&escape_html(tr));
            out.push_str("</div>");
        }
        if !enrich.examples.is_empty() {
            out.push_str("<ul class=\"savi-ai savi-examples\">");
            for ex in enrich.examples.iter().take(3) {
                out.push_str("<li><span class=\"savi-ex-jp\">");
                out.push_str(&escape_html(&ex.jp));
                out.push_str("</span> — <span class=\"savi-ex-en\">");
                out.push_str(&escape_html(&ex.en));
                out.push_str("</span></li>");
            }
            out.push_str("</ul>");
        }
    }

    // Audio — a bare Anki [sound:] directive (not escaped; Anki parses it).
    if let Some(filename) = input.audio_filename {
        out.push_str("<div class=\"savi-audio\">[sound:");
        out.push_str(filename);
        out.push_str("]</div>");
    }

    out
}

/// Escape the five HTML-significant characters so dictionary/subtitle text
/// can't inject markup into a card.
fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            other => out.push(other),
        }
    }
    out
}

/// HTML-escape `sentence` and wrap the first occurrence of `needle` in
/// `<b>…</b>`. When `needle` is empty or absent (e.g. the lemma differs from
/// every surface in the line), the sentence is escaped with no bolding.
fn bold_occurrence(sentence: &str, needle: &str) -> String {
    if needle.is_empty() {
        return escape_html(sentence);
    }
    match sentence.find(needle) {
        Some(at) => {
            let before = &sentence[..at];
            let after = &sentence[at + needle.len()..];
            format!(
                "{}<b class=\"savi-target\">{}</b>{}",
                escape_html(before),
                escape_html(needle),
                escape_html(after)
            )
        }
        None => escape_html(sentence),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(readings: &[&str], glosses: &[&str]) -> CardEntry {
        CardEntry {
            kanji: vec![],
            readings: readings.iter().map(|s| s.to_string()).collect(),
            senses: vec![CardSense {
                pos: vec!["Noun".into()],
                glosses: glosses.iter().map(|s| s.to_string()).collect(),
            }],
        }
    }

    #[test]
    fn front_carries_the_sentence_with_the_surface_bolded() {
        let input = CardInput {
            term: "黙秘",
            surface: Some("黙秘"),
            reading: Some("もくひ"),
            sentence: "黙秘を続けています",
            entries: &[],
            kanji: &[],
            enrichment: None,
            audio_filename: None,
        };
        let card = build_card(&input);
        assert!(card.front.contains("<b class=\"savi-target\">黙秘</b>"), "front: {}", card.front);
        assert!(card.front.contains("を続けています"));
    }

    #[test]
    fn back_carries_headword_reading_and_glosses() {
        let entries = [entry(&["もくひ"], &["silence", "keeping quiet"])];
        let input = CardInput {
            term: "黙秘",
            surface: Some("黙秘"),
            reading: Some("もくひ"),
            sentence: "黙秘を続けています",
            entries: &entries,
            kanji: &[],
            enrichment: None,
            audio_filename: None,
        };
        let card = build_card(&input);
        assert!(card.back.contains("黙秘"));
        assert!(card.back.contains("もくひ"));
        assert!(card.back.contains("silence; keeping quiet"));
        assert_eq!(card.tags, vec!["savi".to_string()]);
    }

    #[test]
    fn audio_filename_renders_a_sound_directive_only_when_present() {
        let base = CardInput {
            term: "猫",
            surface: None,
            reading: None,
            sentence: "猫がいる",
            entries: &[],
            kanji: &[],
            enrichment: None,
            audio_filename: None,
        };
        assert!(!build_card(&base).back.contains("[sound:"));

        let with_audio = CardInput { audio_filename: Some("savi_netflix_1_3.m4a"), ..base };
        assert!(build_card(&with_audio).back.contains("[sound:savi_netflix_1_3.m4a]"));
    }

    #[test]
    fn html_in_the_sentence_is_escaped() {
        let input = CardInput {
            term: "x",
            surface: Some("x"),
            reading: None,
            sentence: "a <script> b & c",
            entries: &[],
            kanji: &[],
            enrichment: None,
            audio_filename: None,
        };
        let card = build_card(&input);
        assert!(card.front.contains("&lt;script&gt;"));
        assert!(card.front.contains("&amp;"));
        assert!(!card.front.contains("<script>"));
    }

    #[test]
    fn kanji_breakdown_renders_keyword_components_and_story() {
        let kanji = [CardKanji {
            ch: '黙',
            keyword: "silence".into(),
            components: vec!["dog".into(), "black".into()],
            story: Some("The black dog stays silent.".into()),
        }];
        let input = CardInput {
            term: "黙秘",
            surface: Some("黙秘"),
            reading: Some("もくひ"),
            sentence: "黙秘",
            entries: &[],
            kanji: &kanji,
            enrichment: None,
            audio_filename: None,
        };
        let back = build_card(&input).back;
        assert!(back.contains("silence"));
        assert!(back.contains("dog, black"));
        assert!(back.contains("The black dog stays silent."));
    }

    #[test]
    fn enrichment_is_optional_and_additive() {
        let enrich = CardEnrichment {
            contextual_meaning: Some("here it means staying silent under questioning".into()),
            sentence_translation: Some("He keeps exercising his right to silence.".into()),
            examples: vec![CardExample { jp: "黙秘する".into(), en: "to remain silent".into() }],
        };
        let input = CardInput {
            term: "黙秘",
            surface: Some("黙秘"),
            reading: None,
            sentence: "黙秘を続けています",
            entries: &[],
            kanji: &[],
            enrichment: Some(&enrich),
            audio_filename: None,
        };
        let back = build_card(&input).back;
        assert!(back.contains("In context:"));
        assert!(back.contains("right to silence"));
        assert!(back.contains("to remain silent"));
    }

    #[test]
    fn a_word_with_no_entry_still_builds_a_valid_card() {
        let input = CardInput {
            term: "しかし",
            surface: Some("しかし"),
            reading: None,
            sentence: "しかし、それは違う",
            entries: &[],
            kanji: &[],
            enrichment: None,
            audio_filename: None,
        };
        let card = build_card(&input);
        assert!(card.front.contains("しかし"));
        assert!(card.back.contains("しかし"));
    }
}
