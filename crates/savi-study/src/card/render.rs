use super::*;

const GOLD: &str = "#D9BE7C";

pub(super) fn render_front(input: &CardInput) -> String {
    let surface = input.surface.unwrap_or(input.term);
    format!(
        "<div class=\"sentence-front\">{}</div>",
        bold_occurrence(input.sentence, surface)
    )
}

pub(super) fn render_back(input: &CardInput) -> String {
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
