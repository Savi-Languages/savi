//! Build an Anki card (front/back HTML) from a mined word + its sentence.
//!
//! Pure and dependency-light: the daemon projects its dictionary entries,
//! kanji breakdown, optional AI enrichment, furigana, and media filenames into
//! the small input types here, so this module compiles and unit-tests without
//! the `dict`/`ja` features or their datasets.
//!
//! The card is a *recognition* card modelled on Ondoku's: the subtitle line
//! (with the mined word highlighted) on the front; on the back the headword,
//! the captured screenshot + line audio, the kanji breakdown, and — when AI
//! enrichment is present — the rich sections (meaning, examples, similar,
//! opposites, note, in-context). With no enrichment it falls back to the plain
//! dictionary glosses. Every layer is additive: missing pieces render nothing.

const GOLD: &str = "#D9BE7C";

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

/// One kanji's breakdown for the card: KANJIDIC readings/meanings + RTK
/// keyword/components/mnemonic + example words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardKanji {
    pub ch: char,
    pub keyword: String,
    pub on: Vec<String>,
    pub kun: Vec<String>,
    pub meanings: Vec<String>,
    pub components: Vec<String>,
    /// The user's own RTK mnemonic.
    pub story: Option<String>,
    /// A second, community RTK mnemonic, shown alongside `story` when present.
    pub community_story: Option<String>,
    pub examples: Vec<CardKanjiExample>,
}

/// One example word containing the kanji.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardKanjiExample {
    pub word: String,
    pub reading: String,
}

/// One AI-generated example sentence.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
pub struct CardExample {
    #[serde(default)]
    pub jp: String,
    #[serde(default)]
    pub reading: String,
    #[serde(default)]
    pub en: String,
}

/// One related word (similar / opposite).
#[derive(
    Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
pub struct CardRelated {
    #[serde(default)]
    pub word: String,
    #[serde(default)]
    pub reading: String,
    #[serde(default)]
    pub meaning: String,
}

/// Optional AI enrichment (Lesson 2), mirroring Ondoku's card fields. Every
/// field is optional so a partial or absent enrichment still yields a valid
/// card. Serializable so the daemon can cache it on disk by content hash.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
pub struct CardEnrichment {
    /// Pitch-accent display string, e.g. "【LHHHHL】 (heiban)".
    #[serde(default)]
    pub pitch_display: Option<String>,
    /// 2-3 sentence explanation of the word incl. nuance + usage.
    #[serde(default)]
    pub core_meaning: Option<String>,
    /// Metaphorical / extended usage, if any.
    #[serde(default)]
    pub metaphorical: Option<String>,
    #[serde(default)]
    pub examples: Vec<CardExample>,
    #[serde(default)]
    pub similar: Vec<CardRelated>,
    #[serde(default)]
    pub opposites: Vec<CardRelated>,
    /// One interesting cultural/linguistic note.
    #[serde(default)]
    pub interesting: Option<String>,
    /// Natural-language translation of the whole sentence.
    #[serde(default)]
    pub sentence_translation: Option<String>,
    /// How the word is used *in this sentence* (vs the bare dictionary gloss).
    /// Pre-split field, kept for back-compat; superseded by `word_in_context`
    /// and rendered as its fallback so older cached enrichments still show.
    #[serde(default)]
    pub contextual_meaning: Option<String>,
    /// What the target word *functions to do* in this line — its role, nuance,
    /// and tone here, informed by the lines immediately before and after
    /// (word-in-context).
    #[serde(default)]
    pub word_in_context: Option<String>,
    /// What the speaker is *implying* by this line given the surrounding scene
    /// — the subtext, the implied (often omitted) subject, and who is speaking
    /// to whom (sentence-in-context).
    #[serde(default)]
    pub sentence_in_context: Option<String>,
}

impl CardEnrichment {
    /// Whether there's enough here to render the rich meaning sections (vs
    /// falling back to the plain dictionary glosses).
    fn has_rich_body(&self) -> bool {
        self.core_meaning.as_deref().is_some_and(|s| !s.is_empty())
            || !self.examples.is_empty()
            || !self.similar.is_empty()
            || !self.opposites.is_empty()
    }
}

/// One furigana token of the sentence's reading line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardFuriganaToken {
    pub text: String,
    /// Hiragana reading — `Some` only for kanji-bearing tokens.
    pub reading: Option<String>,
    /// True for the mined word, so it's highlighted in the reading line.
    pub is_target: bool,
}

/// Everything needed to render one card. Borrowed — the daemon owns the data.
pub struct CardInput<'a> {
    /// Headword (dictionary form / lemma) shown on the back.
    pub term: &'a str,
    /// The inflected surface to bold inside the sentence (falls back to
    /// `term`).
    pub surface: Option<&'a str>,
    pub reading: Option<&'a str>,
    /// The full subtitle line the word was mined from.
    pub sentence: &'a str,
    pub entries: &'a [CardEntry],
    pub kanji: &'a [CardKanji],
    /// The sentence tokenized for a furigana reading line (empty = no section).
    pub furigana: &'a [CardFuriganaToken],
    pub enrichment: Option<&'a CardEnrichment>,
    /// Anki media filename of the captured video frame (`<img>` on the back).
    pub image_filename: Option<&'a str>,
    /// Anki media filename of the clipped line audio (`[sound:]` on the back).
    pub audio_filename: Option<&'a str>,
}

/// A built card: the two Anki fields plus tags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub front: String,
    pub back: String,
    pub tags: Vec<String>,
}

/// Render `input` into front/back HTML. Never fails: missing pieces render
/// nothing.
pub fn build_card(input: &CardInput) -> Card {
    Card {
        front: render_front(input),
        back: render_back(input),
        tags: vec!["savi".to_string()],
    }
}

fn render_front(input: &CardInput) -> String {
    let surface = input.surface.unwrap_or(input.term);
    format!(
        "<div class=\"sentence-front\">{}</div>",
        bold_occurrence(input.sentence, surface)
    )
}

fn render_back(input: &CardInput) -> String {
    let mut out = String::new();

    // ── Headword + reading + pitch ──────────────────────────────────────
    out.push_str(&div("word", &escape_html(input.term)));
    if let Some(r) = input.reading.filter(|r| !r.is_empty() && *r != input.term)
    {
        out.push_str(&div("reading", &escape_html(r)));
    }
    if let Some(p) = input
        .enrichment
        .and_then(|e| e.pitch_display.as_deref())
        .filter(|s| !s.is_empty())
    {
        out.push_str(&div("pitch", &escape_html(p)));
    }

    // ── Screenshot + audio (savi's extras over Ondoku) ──────────────────
    if let Some(img) = input.image_filename {
        out.push_str(&format!(
            "<img class=\"savi-shot\" src=\"{}\">",
            escape_html(img)
        ));
    }
    if let Some(a) = input.audio_filename {
        out.push_str(&format!("<div class=\"savi-audio\">[sound:{a}]</div>"));
    }

    // ── Kanji breakdown (offline KANJIDIC + RTK) ────────────────────────
    if !input.kanji.is_empty() {
        out.push_str(
            "<hr><div class=\"section\"><div \
             class=\"section-title\">🧩 Kanji</div>",
        );
        for k in input.kanji {
            out.push_str("<div class=\"kanji-block\">");
            out.push_str(&format!(
                "<span class=\"kanji-char\">{}</span>",
                escape_html(&k.ch.to_string())
            ));
            // Meaning: RTK keyword, else the KANJIDIC meanings.
            let meaning = if !k.keyword.is_empty() {
                k.keyword.clone()
            } else {
                k.meanings.join(", ")
            };
            out.push_str(&format!(
                "<span class=\"kanji-meaning\">{}</span>",
                escape_html(&meaning)
            ));
            // On'yomi / kun'yomi — separate labelled rows, each reading its own
            // chip (Ondoku's dictionary layout) instead of a crammed
            // dot-joined "音 …／訓 …" line that's hard to scan.
            let on_row = reading_row("音", &k.on);
            let kun_row = reading_row("訓", &k.kun);
            if !on_row.is_empty() || !kun_row.is_empty() {
                out.push_str(&format!(
                    "<div class=\"kanji-readings\">{on_row}{kun_row}</div>"
                ));
            }
            // RTK primitive components.
            if !k.components.is_empty() {
                out.push_str(&format!(
                    "<div class=\"kanji-comp\">構成: {}</div>",
                    escape_html(&k.components.join(", "))
                ));
            }
            // Review cards use only the community RTK story. Keep the source
            // explicit so cached/imported cards can be filtered consistently.
            if let Some(story) =
                k.community_story.as_deref().filter(|s| !s.is_empty())
            {
                out.push_str(&format!(
                    "<div class=\"kanji-story\"><span \
                     class=\"kanji-story-src\">RTK</span> {}</div>",
                    escape_html(story)
                ));
            }
            // Example words containing the kanji.
            if !k.examples.is_empty() {
                let ex = k
                    .examples
                    .iter()
                    .map(|e| {
                        if e.reading.is_empty() {
                            escape_html(&e.word)
                        } else {
                            format!(
                                "{}（{}）",
                                escape_html(&e.word),
                                escape_html(&e.reading)
                            )
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("、");
                out.push_str(&format!(
                    "<div class=\"kanji-examples\">例 {ex}</div>"
                ));
            }
            out.push_str("</div>");
        }
        out.push_str("</div>");
    }

    // ── Meaning: rich (AI) or basic (dictionary glosses) ────────────────
    match input.enrichment {
        Some(e) if e.has_rich_body() => render_rich_meaning(&mut out, e),
        _ => render_basic_meaning(&mut out, input.entries),
    }

    // ── 読み方 furigana reading line ────────────────────────────────────
    if input.furigana.iter().any(|t| t.reading.is_some()) {
        out.push_str(
            "<div class=\"section\"><div \
             class=\"section-title\">読み方</div><div class=\"furigana\">",
        );
        for t in input.furigana {
            let surf = escape_html(&t.text);
            let body = match t.reading.as_deref() {
                Some(r) if !r.is_empty() => {
                    format!("<ruby>{surf}<rt>{}</rt></ruby>", escape_html(r))
                }
                _ => surf,
            };
            if t.is_target {
                out.push_str(&format!(
                    "<span class=\"furigana-target\">{body}</span>"
                ));
            } else {
                out.push_str(&body);
            }
        }
        out.push_str("</div></div>");
    }

    // ── In Context (AI): literal translation, then two context lenses ───
    //   • Word in context — what the mined word *does* in this line, informed
    //     by the lines before/after (falls back to the pre-split
    //     `contextual_meaning` so older cached enrichments still render).
    //   • Scene & subtext — what the speaker is *implying*, given the scene.
    if let Some(e) = input.enrichment {
        let tr = e.sentence_translation.as_deref().filter(|s| !s.is_empty());
        let word_ctx = e
            .word_in_context
            .as_deref()
            .or(e.contextual_meaning.as_deref())
            .filter(|s| !s.is_empty());
        let scene_ctx =
            e.sentence_in_context.as_deref().filter(|s| !s.is_empty());
        if tr.is_some() || word_ctx.is_some() || scene_ctx.is_some() {
            out.push_str(
                "<hr><div class=\"section\"><div \
                 class=\"section-title\">🔍 In Context</div>",
            );
            if let Some(t) = tr {
                out.push_str(&format!(
                    "<div class=\"ctx-translation\">\"{}\"</div>",
                    escape_html(t)
                ));
            }
            if let Some(w) = word_ctx {
                out.push_str(
                    "<div class=\"ctx-block\"><span \
                     class=\"ctx-label\">Word in context</span>",
                );
                out.push_str(&format!(
                    "<div class=\"ctx-meaning\">{}</div></div>",
                    escape_html(w)
                ));
            }
            if let Some(s) = scene_ctx {
                out.push_str(
                    "<div class=\"ctx-block\"><span \
                     class=\"ctx-label\">Scene &amp; subtext</span>",
                );
                out.push_str(&format!(
                    "<div class=\"ctx-meaning\">{}</div></div>",
                    escape_html(s)
                ));
            }
            out.push_str("</div>");
        }
    }

    out
}

fn render_rich_meaning(out: &mut String, e: &CardEnrichment) {
    out.push_str(
        "<hr><div class=\"section\"><div class=\"section-title\">💡 \
         Meaning</div>",
    );
    if let Some(cm) = e.core_meaning.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&div("meaning-text", &escape_html(cm)));
    }
    if let Some(m) = e.metaphorical.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(&div("metaphor", &escape_html(m)));
    }
    out.push_str("</div>");

    if !e.examples.is_empty() {
        out.push_str(
            "<div class=\"section\"><div class=\"section-title\">🧾 \
             Examples</div>",
        );
        for ex in e.examples.iter().take(3) {
            out.push_str("<div class=\"example\">");
            out.push_str(&div("example-jp", &escape_html(&ex.jp)));
            if !ex.reading.is_empty() {
                out.push_str(&div(
                    "example-reading",
                    &escape_html(&ex.reading),
                ));
            }
            out.push_str(&format!(
                "<div class=\"example-en\">\"{}\"</div>",
                escape_html(&ex.en)
            ));
            out.push_str("</div>");
        }
        out.push_str("</div>");
    }

    if !e.similar.is_empty() || !e.opposites.is_empty() {
        out.push_str("<hr>");
    }
    render_related(out, "🔁 Similar Words", &e.similar);
    render_related(out, "⚖️ Opposites", &e.opposites);

    if let Some(n) = e.interesting.as_deref().filter(|s| !s.is_empty()) {
        out.push_str(
            "<div class=\"section\"><div class=\"section-title\">✨ Note</div>",
        );
        out.push_str(&div("interesting", &escape_html(n)));
        out.push_str("</div>");
    }
}

fn render_basic_meaning(out: &mut String, entries: &[CardEntry]) {
    let mut items = String::new();
    for entry in entries.iter().take(2) {
        for sense in entry.senses.iter().take(4) {
            if sense.glosses.is_empty() {
                continue;
            }
            items.push_str("<div class=\"sense\">");
            if let Some(pos) = sense.pos.first() {
                items.push_str(&format!(
                    "<span class=\"pos\">{}</span>",
                    escape_html(pos)
                ));
            }
            items.push_str(&format!(
                "<span class=\"gloss\">{}</span>",
                escape_html(&sense.glosses.join("; "))
            ));
            items.push_str("</div>");
        }
    }
    if !items.is_empty() {
        out.push_str(
            "<hr><div class=\"section\"><div \
             class=\"section-title\">💡 Meanings</div>",
        );
        out.push_str(&items);
        out.push_str("</div>");
    }
}

fn render_related(out: &mut String, title: &str, items: &[CardRelated]) {
    if items.is_empty() {
        return;
    }
    out.push_str(&format!(
        "<div class=\"section\"><div class=\"section-title\">{title}</div>"
    ));
    for r in items {
        out.push_str(&format!(
            "<div class=\"related\"><span class=\"related-word\">{}</span>（{}） \
                 — {}</div>",
            escape_html(&r.word),
            escape_html(&r.reading),
            escape_html(&r.meaning)
        ));
    }
    out.push_str("</div>");
}

fn div(class: &str, inner: &str) -> String {
    format!("<div class=\"{class}\">{inner}</div>")
}

/// One kanji-reading row: a label (音/訓) plus each reading as its own chip.
/// Empty when there are no readings, so the row is omitted entirely.
fn reading_row(label: &str, readings: &[String]) -> String {
    if readings.is_empty() {
        return String::new();
    }
    let chips: String = readings
        .iter()
        .map(|r| {
            format!(
                "<span class=\"kanji-reading-chip\">{}</span>",
                escape_html(r)
            )
        })
        .collect();
    format!(
        "<div class=\"kanji-reading-row\"><span \
             class=\"kanji-reading-label\">{}</span><span \
             class=\"kanji-reading-chips\">{chips}</span></div>",
        escape_html(label)
    )
}

/// Escape the five HTML-significant characters.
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

/// HTML-escape `sentence` and wrap the first occurrence of `needle` in a gold
/// bold span (Ondoku's highlight). Empty/absent needle → no bolding.
fn bold_occurrence(sentence: &str, needle: &str) -> String {
    if needle.is_empty() {
        return escape_html(sentence);
    }
    match sentence.find(needle) {
        Some(at) => format!(
            "{}<b style=\"color:{GOLD}\">{}</b>{}",
            escape_html(&sentence[..at]),
            escape_html(needle),
            escape_html(&sentence[at + needle.len()..])
        ),
        None => escape_html(sentence),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base<'a>() -> CardInput<'a> {
        CardInput {
            term: "黙秘",
            surface: Some("黙秘"),
            reading: Some("もくひ"),
            sentence: "黙秘を続けています",
            entries: &[],
            kanji: &[],
            furigana: &[],
            enrichment: None,
            image_filename: None,
            audio_filename: None,
        }
    }

    #[test]
    fn front_carries_the_sentence_with_the_surface_bolded() {
        let card = build_card(&base());
        assert!(card.front.contains("sentence-front"));
        assert!(card.front.contains("黙秘</b>"), "front: {}", card.front);
        assert!(card.front.contains("を続けています"));
    }

    #[test]
    fn basic_back_uses_dictionary_glosses_when_no_enrichment() {
        let entries = [CardEntry {
            kanji: vec![],
            readings: vec!["もくひ".into()],
            senses: vec![CardSense {
                pos: vec!["Noun".into()],
                glosses: vec!["silence".into()],
            }],
        }];
        let card = build_card(&CardInput {
            entries: &entries,
            ..base()
        });
        assert!(card.back.contains("💡 Meanings"));
        assert!(card.back.contains("silence"));
        assert_eq!(card.tags, vec!["savi".to_string()]);
    }

    #[test]
    fn rich_back_renders_ondoku_sections() {
        let enrich = CardEnrichment {
            pitch_display: Some("【LHL】 (nakadaka)".into()),
            core_meaning: Some("the right to remain silent".into()),
            metaphorical: Some("staying tight-lipped".into()),
            examples: vec![CardExample {
                jp: "黙秘する".into(),
                reading: "もくひする".into(),
                en: "to remain silent".into(),
            }],
            similar: vec![CardRelated {
                word: "沈黙".into(),
                reading: "ちんもく".into(),
                meaning: "silence".into(),
            }],
            opposites: vec![CardRelated {
                word: "自白".into(),
                reading: "じはく".into(),
                meaning: "confession".into(),
            }],
            interesting: Some("a legal term".into()),
            sentence_translation: Some(
                "He keeps exercising his right to silence.".into(),
            ),
            contextual_meaning: None,
            word_in_context: Some(
                "here it marks an active refusal, not mere quiet".into(),
            ),
            sentence_in_context: Some(
                "the suspect is stonewalling the detective".into(),
            ),
        };
        let back = build_card(&CardInput {
            enrichment: Some(&enrich),
            ..base()
        })
        .back;
        assert!(back.contains("【LHL】 (nakadaka)"));
        assert!(back.contains("💡 Meaning"));
        assert!(back.contains("the right to remain silent"));
        assert!(back.contains("🧾 Examples"));
        assert!(back.contains("to remain silent"));
        assert!(back.contains("🔁 Similar Words") && back.contains("沈黙"));
        assert!(back.contains("⚖️ Opposites") && back.contains("自白"));
        assert!(back.contains("✨ Note") && back.contains("a legal term"));
        assert!(back.contains("🔍 In Context"));
        assert!(back.contains("right to silence"));
        // Both context lenses render, each under its own label.
        assert!(
            back.contains("Word in context") && back.contains("active refusal")
        );
        assert!(
            back.contains("Scene &amp; subtext")
                && back.contains("stonewalling")
        );
        // Rich card replaces the raw gloss list.
        assert!(!back.contains("💡 Meanings"));
    }

    #[test]
    fn legacy_contextual_meaning_falls_back_under_word_in_context() {
        // Enrichments cached before the word/sentence split only have
        // `contextual_meaning`; it must still surface (under "Word in
        // context").
        let enrich = CardEnrichment {
            contextual_meaning: Some("refusing to answer here".into()),
            ..Default::default()
        };
        let back = build_card(&CardInput {
            enrichment: Some(&enrich),
            ..base()
        })
        .back;
        assert!(back.contains("🔍 In Context"));
        assert!(
            back.contains("Word in context")
                && back.contains("refusing to answer here")
        );
        assert!(
            !back.contains("Scene &amp; subtext"),
            "no scene field in legacy data"
        );
    }

    #[test]
    fn screenshot_and_audio_render_when_present() {
        let card = build_card(&CardInput {
            image_filename: Some("savi_netflix_1_3.jpg"),
            audio_filename: Some("savi_netflix_1_3.m4a"),
            ..base()
        });
        assert!(card.back.contains(
            "<img class=\"savi-shot\" src=\"savi_netflix_1_3.jpg\">"
        ));
        assert!(card.back.contains("[sound:savi_netflix_1_3.m4a]"));
        // And absent when not provided.
        assert!(!build_card(&base()).back.contains("savi-shot"));
    }

    #[test]
    fn furigana_section_renders_ruby_and_highlights_the_target() {
        let furi = [
            CardFuriganaToken {
                text: "黙秘".into(),
                reading: Some("もくひ".into()),
                is_target: true,
            },
            CardFuriganaToken {
                text: "を".into(),
                reading: None,
                is_target: false,
            },
        ];
        let back = build_card(&CardInput {
            furigana: &furi,
            ..base()
        })
        .back;
        assert!(back.contains("読み方"));
        assert!(back.contains("<ruby>黙秘<rt>もくひ</rt></ruby>"));
        assert!(back.contains("furigana-target"));
    }

    #[test]
    fn kanji_block_renders_readings_components_story_and_examples() {
        let kanji = [CardKanji {
            ch: '黙',
            keyword: "silence".into(),
            on: vec!["モク".into(), "ボク".into()],
            kun: vec!["だま.る".into()],
            meanings: vec!["silence".into()],
            components: vec!["dog".into(), "black".into()],
            story: Some("the black dog stays silent".into()),
            community_story: Some(
                "a computer and chihuahua thrown on the fire".into(),
            ),
            examples: vec![CardKanjiExample {
                word: "沈黙".into(),
                reading: "ちんもく".into(),
            }],
        }];
        let back = build_card(&CardInput {
            kanji: &kanji,
            ..base()
        })
        .back;
        // On/Kun render as labelled rows of individual chips, not a crammed
        // line.
        assert!(back.contains("kanji-reading-chip"), "reading chips: {back}");
        assert!(
            back.contains(">モク</span>") && back.contains(">ボク</span>"),
            "separate on chips"
        );
        assert!(back.contains(">だま.る</span>"), "kun chip");
        assert!(
            back.contains("kanji-reading-label"),
            "on/kun labels present"
        );
        assert!(back.contains("構成: dog, black"), "components");
        assert!(
            !back.contains("the black dog stays silent"),
            "personal story excluded"
        );
        // Only the community RTK story renders.
        assert!(
            back.contains("a computer and chihuahua thrown on the fire"),
            "community story"
        );
        assert!(
            !back.contains(">Mine</span>") && back.contains(">RTK</span>"),
            "RTK only: {back}"
        );
        assert!(back.contains("沈黙（ちんもく）"), "example word");
    }

    #[test]
    fn personal_story_is_not_a_fallback_when_rtk_is_missing() {
        // Missing community data must not fall back to a personal story.
        let kanji = [CardKanji {
            ch: '黙',
            keyword: "silence".into(),
            on: vec![],
            kun: vec![],
            meanings: vec!["silence".into()],
            components: vec![],
            story: Some("only mine".into()),
            community_story: None,
            examples: vec![],
        }];
        let back = build_card(&CardInput {
            kanji: &kanji,
            ..base()
        })
        .back;
        assert!(!back.contains("only mine"));
        assert!(
            !back.contains("kanji-story-src"),
            "no label for a lone story"
        );
    }

    #[test]
    fn html_in_data_is_escaped() {
        let card = build_card(&CardInput {
            sentence: "a <b> & c",
            surface: Some("x"),
            ..base()
        });
        assert!(
            card.front.contains("&lt;b&gt;") && card.front.contains("&amp;")
        );
        assert!(!card.front.contains("<b> &"));
    }

    #[test]
    fn a_word_with_nothing_still_builds_a_valid_card() {
        let card = build_card(&CardInput {
            reading: None,
            ..base()
        });
        assert!(card.front.contains("黙秘"));
        assert!(card.back.contains("黙秘"));
    }
}
