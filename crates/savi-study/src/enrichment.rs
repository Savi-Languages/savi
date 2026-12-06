//! Decode card details from provider responses.
use crate::card::CardEnrichment;

/// Parse a reply straight into a [`CardEnrichment`] (its field names match the
/// prompt keys), tolerating a stray ```json fence and missing keys, then clean
/// it. `None` when nothing usable came back.
pub fn parse_enrichment(text: &str) -> Option<CardEnrichment> {
    let cleaned = model_json(text);
    let parsed: CardEnrichment = serde_json::from_str(&cleaned).ok()?;
    clean(parsed)
}

/// Escape raw control characters (U+0000–U+001F) that appear *inside* JSON
/// string literals. Some models (notably `gemini-2.5-flash`) emit a multi-line
/// string value with a literal newline — invalid JSON that makes
/// `serde_json::from_str` reject the whole object, silently dropping the
/// enrichment. Newline/CR/tab become their JSON escapes, other control chars
/// become `\uXXXX`. Structural whitespace *between* tokens (outside strings) is
/// left untouched, and already-escaped sequences pass through verbatim.
fn escape_control_chars_in_strings(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 16);
    let (mut in_string, mut escaped) = (false, false);
    for c in s.chars() {
        if in_string {
            if escaped {
                // The char after a backslash is part of an escape sequence —
                // copy it as-is (don't re-interpret a `\"` as a string end).
                out.push(c);
                escaped = false;
                continue;
            }
            match c {
                '\\' => {
                    out.push(c);
                    escaped = true;
                }
                '"' => {
                    out.push(c);
                    in_string = false;
                }
                '\n' => out.push_str("\\n"),
                '\r' => out.push_str("\\r"),
                '\t' => out.push_str("\\t"),
                c if (c as u32) < 0x20 => {
                    out.push_str(&format!("\\u{:04x}", c as u32))
                }
                _ => out.push(c),
            }
        } else {
            if c == '"' {
                in_string = true;
            }
            out.push(c);
        }
    }
    out
}

/// Pull the outermost `{ … }` from a reply — handles a ```json fence AND stray
/// prose before/after the object (some models add it despite "JSON only").
fn extract_json_object(text: &str) -> String {
    let t = strip_code_fences(text);
    match (t.find('{'), t.rfind('}')) {
        (Some(a), Some(b)) if b > a => t[a..=b].to_string(),
        _ => t,
    }
}

fn clean(mut e: CardEnrichment) -> Option<CardEnrichment> {
    let opt = |o: Option<String>| {
        o.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
    };
    e.pitch_display = opt(e.pitch_display);
    e.core_meaning = opt(e.core_meaning);
    e.metaphorical = opt(e.metaphorical);
    e.interesting = opt(e.interesting);
    e.sentence_translation = opt(e.sentence_translation);
    e.contextual_meaning = opt(e.contextual_meaning);
    e.word_in_context = opt(e.word_in_context);
    e.sentence_in_context = opt(e.sentence_in_context);
    e.examples
        .retain(|x| !x.jp.trim().is_empty() && !x.en.trim().is_empty());
    e.examples.truncate(3);
    e.similar.retain(|r| !r.word.trim().is_empty());
    e.opposites.retain(|r| !r.word.trim().is_empty());

    let has_anything = e.pitch_display.is_some()
        || e.core_meaning.is_some()
        || e.metaphorical.is_some()
        || e.interesting.is_some()
        || e.sentence_translation.is_some()
        || e.contextual_meaning.is_some()
        || e.word_in_context.is_some()
        || e.sentence_in_context.is_some()
        || !e.examples.is_empty()
        || !e.similar.is_empty()
        || !e.opposites.is_empty();
    has_anything.then_some(e)
}

fn strip_code_fences(text: &str) -> String {
    let t = text.trim();
    let t = t
        .strip_prefix("```json")
        .or_else(|| t.strip_prefix("```"))
        .unwrap_or(t);
    let t = t.strip_suffix("```").unwrap_or(t);
    t.trim().to_string()
}

/// Normalize the JSON object returned by a learning model.
pub fn model_json(text: &str) -> String {
    escape_control_chars_in_strings(&extract_json_object(text))
}
