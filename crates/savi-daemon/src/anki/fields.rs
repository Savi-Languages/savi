use super::*;

/// Normalize a raw Anki field down to the bare word.
///
/// Order matters and is fixed:
/// 1. strip HTML tags (`<b>`, `<img …>`, `<br>`, …),
/// 2. decode the common entities (`&amp;` last, so `&amp;lt;` → `&lt;`
///    stays literal text exactly as Anki renders it),
/// 3. strip square-bracket groups — Anki uses them for furigana ruby
///    (`漢字[かんじ]` → `漢字`) and `[sound:…]` tags; the ASCII space Anki
///    inserts before a ruby base segment (` 漢字[かんじ]`) is removed with
///    its bracket,
/// 4. trim surrounding whitespace, including full-width U+3000 and NBSP.
pub fn clean_field(raw: &str) -> String {
    let no_tags = strip_html_tags(raw);
    let decoded = decode_entities(&no_tags);
    let no_brackets = strip_bracket_groups(&decoded);
    strip_paren_groups(&no_brackets).trim().to_string()
}

/// Drop `(…)` and `（…）` groups — mining decks put the reading (or a gloss)
/// in parentheses after the word or sentence (`店を出た (みせ を で た)`).
/// Mirrors [`strip_bracket_groups`]; handles both ASCII and full-width parens,
/// nesting, and an unclosed `(` (drops the remainder).
fn strip_paren_groups(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0u32;
    for c in s.chars() {
        match c {
            '(' | '（' => depth += 1,
            ')' | '）' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

/// Drop `<…>` spans. An unclosed `<` drops the remainder — for word fields
/// that is always a broken tag remnant, never prose.
fn strip_html_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out
}

fn highlighted_html_targets(raw: &str) -> Vec<String> {
    let mut targets = Vec::new();
    for (open, close) in [("<b", "</b>"), ("<strong", "</strong>")] {
        let mut rest = raw;
        while let Some(start) = rest.to_ascii_lowercase().find(open) {
            let tag = &rest[start + open.len()..];
            if !tag.starts_with('>')
                && !tag.chars().next().is_some_and(char::is_whitespace)
            {
                let next = tag
                    .char_indices()
                    .nth(1)
                    .map_or(tag.len(), |(index, _)| index);
                rest = &tag[next..];
                continue;
            }
            let Some(tag_end) = tag.find('>') else { break };
            let after = &tag[tag_end + 1..];
            let Some(end) = after.to_ascii_lowercase().find(close) else {
                break;
            };
            let target = clean_field(&after[..end]);
            if !target.is_empty() {
                targets.push(target);
            }
            rest = &after[end + close.len()..];
        }
    }
    targets
}

fn cloze_targets(raw: &str) -> Vec<String> {
    let mut targets = Vec::new();
    let mut rest = raw;
    while let Some(start) = rest.find("{{c") {
        let candidate = &rest[start + 3..];
        let Some(marker) = candidate.find("::") else {
            break;
        };
        if !candidate[..marker].chars().all(|c| c.is_ascii_digit()) {
            rest = candidate;
            continue;
        }
        let value = &candidate[marker + 2..];
        let Some(end) = value.find("}}") else { break };
        let raw_target = value[..end].split("::").next().unwrap_or("");
        let target = clean_field(raw_target);
        if !target.is_empty() {
            targets.push(target);
        }
        rest = &value[end + 2..];
    }
    targets
}

pub(super) fn field_candidates(
    note: &NoteInfo,
    reportable: &impl Fn(&str) -> Vec<String>,
) -> Vec<(String, String)> {
    const PREFERRED: [&str; 9] = [
        "expression",
        "word",
        "vocabulary",
        "target word",
        "headword",
        "front",
        "sentence",
        "text",
        "back",
    ];
    for name in PREFERRED {
        let Some(raw) = note
            .fields
            .iter()
            .find(|(field, _)| field.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.value.as_str())
        else {
            continue;
        };
        let mut highlighted = highlighted_html_targets(raw);
        highlighted.extend(cloze_targets(raw));
        highlighted.retain(|text| {
            text.chars().count() <= 500 && !reportable(text).is_empty()
        });
        highlighted.sort();
        highlighted.dedup();
        if !highlighted.is_empty() {
            return highlighted
                .into_iter()
                .map(|text| (text, "highlighted target".to_string()))
                .collect();
        }
        let whole = clean_field(raw);
        if !whole.is_empty()
            && whole.chars().count() <= 500
            && !reportable(&whole).is_empty()
        {
            let method = if matches!(
                name,
                "expression"
                    | "word"
                    | "vocabulary"
                    | "target word"
                    | "headword"
            ) {
                "explicit expression"
            } else {
                "whole card prompt"
            };
            return vec![(whole, method.to_string())];
        }
    }
    Vec::new()
}

/// Decode the entities Anki fields actually contain. `&amp;` goes LAST so
/// double-escaped text (`&amp;lt;`) decodes one level, like a browser.
/// `&nbsp;` becomes a plain space so the final trim can eat it.
fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

/// Drop every `[…]` group — Anki uses square brackets for furigana readings
/// and `[sound:…]` tags; literal brackets in a word field are vanishingly
/// rare. When a group annotated a non-empty base segment that was preceded
/// by an ASCII space (Anki's ruby separator, as in `日本[にほん] 語[ご]`),
/// that space is removed with it. A space before a base-less group (e.g.
/// `黙秘 [sound:…]`) is NOT a separator and is left for the final trim.
fn strip_bracket_groups(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    // Byte offset in `out` of the most recent space, while it is still a
    // candidate ruby separator; chars emitted since it form the base segment.
    let mut sep_space: Option<usize> = None;
    let mut base_chars_since_sep = 0usize;
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        match c {
            '[' => {
                // Skip the bracket content (an unclosed `[` drops the rest).
                for c2 in chars.by_ref() {
                    if c2 == ']' {
                        break;
                    }
                }
                if base_chars_since_sep > 0 {
                    if let Some(pos) = sep_space {
                        out.remove(pos);
                    }
                }
                sep_space = None;
                base_chars_since_sep = 0;
            }
            ' ' => {
                sep_space = Some(out.len());
                base_chars_since_sep = 0;
                out.push(' ');
            }
            _ => {
                out.push(c);
                base_chars_since_sep += 1;
            }
        }
    }
    out
}

// ── Sentence detection ───────────────────────────────────────────────────

/// Heuristic gate for sentence-mining cards, run on CLEANED text.
///
/// Deliberately simple and aggressive (skipping a borderline note costs one
/// row in the import report; importing a sentence as a "lemma" pollutes the
/// word DB): a note looks like a sentence when it contains a sentence-ending
/// punctuation mark (。．.!？?！) anywhere, OR is longer than 12 chars.
pub fn looks_like_sentence(cleaned: &str) -> bool {
    const SENTENCE_ENDERS: [char; 7] = ['。', '．', '.', '!', '？', '?', '！'];
    cleaned.contains(SENTENCE_ENDERS) || cleaned.chars().count() > 12
}

// ── Per-note knowledge aggregation ───────────────────────────────────────
