//! Salvaging JSON out of an LLM reply.
//!
//! `POST /v2/ai/chat` has no schema-constrained output mode — no
//! `response_format`, no tool calls — so "reply with JSON" is a request,
//! not a guarantee, and every caller has to cope with what actually comes
//! back. The steps exist because of failures observed from real providers,
//! not hypothetical ones.
//!
//! There are two other implementations of this in the repo and that is
//! deliberate rather than careless: `savi-daemon`'s `enrichment.rs` holds
//! the private original, and `packages/ui/src/lib/llmJson.ts` the TS twin.
//! The cloud cannot link the daemon (it does not even build on Linux), and
//! savi-core is kept to event types, the analyzer and the Level-2 seam, so
//! a JSON salvager has no home there. What this file DOES remove is the
//! ad-hoc copies: `scene_coach.rs` stripped its own code fences inline and
//! handled none of the rest.
//!
//! Outside `sim/` on purpose, mirroring the TS: nothing here is about
//! scenes, and the next LLM-reading feature should not reinvent it.

/// Strip a leading ```json / ``` fence and its trailing ```.
pub fn strip_code_fences(text: &str) -> String {
    let mut t = text.trim();
    if let Some(rest) = t.strip_prefix("```json") {
        t = rest;
    } else if let Some(rest) = t.strip_prefix("```") {
        t = rest;
    }
    if let Some(rest) = t.strip_suffix("```") {
        t = rest;
    }
    t.trim().to_string()
}

/// The outermost `{ … }`, ignoring prose either side of it.
///
/// Models add a "Here's the scene:" preamble despite being told not to; the
/// object is still in there. Returns the input unchanged when there is no
/// balanced-looking pair, so the caller's parse fails on the real text
/// rather than on a truncation of it.
pub fn extract_json_object(text: &str) -> String {
    let t = strip_code_fences(text);
    match (t.find('{'), t.rfind('}')) {
        (Some(a), Some(b)) if b > a => t[a..=b].to_string(),
        _ => t,
    }
}

/// As `extract_json_object`, for a reply whose top level is an array.
pub fn extract_json_array(text: &str) -> String {
    let t = strip_code_fences(text);
    match (t.find('['), t.rfind(']')) {
        (Some(a), Some(b)) if b > a => t[a..=b].to_string(),
        _ => t,
    }
}

/// Escape raw control characters that appear INSIDE string literals.
///
/// `gemini-2.5-flash` emits multi-line string values with a literal newline
/// — invalid JSON that makes the whole object unparseable, so one stray
/// newline in a stage direction would otherwise throw away an entire scene
/// brief. Whitespace BETWEEN tokens is structural and left alone, and an
/// already-escaped sequence passes through verbatim (so `\"` is not
/// mistaken for the end of the string).
pub fn escape_control_chars_in_strings(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_string = false;
    let mut escaped = false;
    for c in s.chars() {
        if !in_string {
            if c == '"' {
                in_string = true;
            }
            out.push(c);
            continue;
        }
        if escaped {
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
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out
}

/// What shape the reply's top level is expected to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    Object,
    Array,
}

/// Parse an LLM reply into `T`, or `None` if nothing usable came back.
///
/// The validator is MANDATORY and there is no cast-it-through escape hatch
/// on purpose: a reply that parses as JSON but carries the wrong fields is
/// the common failure, and accepting it turns that into a missing value
/// three layers away instead of a clean retry here.
pub fn parse_llm_json<T, F>(
    text: &str,
    shape: Shape,
    mut validate: F,
) -> Option<T>
where
    F: FnMut(&serde_json::Value) -> Option<T>,
{
    let extracted = match shape {
        Shape::Array => extract_json_array(text),
        Shape::Object => extract_json_object(text),
    };
    let repaired = escape_control_chars_in_strings(&extracted);
    for candidate in [extracted.as_str(), repaired.as_str()] {
        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(candidate)
        {
            return validate(&parsed);
        }
    }
    None
}

// ── Validator helpers ───────────────────────────────────────────────────
// Small enough that each caller could write them, common enough that six
// copies would drift.

/// A non-empty trimmed string, or `None`. Blank and whitespace-only are the
/// same thing — a model that "answered" with three spaces did not answer.
pub fn as_text(v: Option<&serde_json::Value>) -> Option<String> {
    let t = v?.as_str()?.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// The array at this key, or empty — never an error. A model that sent an
/// object where a list belonged gets the same treatment as one that sent
/// nothing, because both mean "no usable items".
pub fn as_array(v: Option<&serde_json::Value>) -> &[serde_json::Value] {
    v.and_then(|v| v.as_array()).map_or(&[], |a| a.as_slice())
}

/// Every string in the array at this key, blanks dropped.
pub fn as_texts(v: Option<&serde_json::Value>) -> Vec<String> {
    as_array(v)
        .iter()
        .filter_map(|x| as_text(Some(x)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_a_fence_either_spelling() {
        assert_eq!(strip_code_fences("```json\n{\"a\":1}\n```"), "{\"a\":1}");
        assert_eq!(strip_code_fences("```\n{\"a\":1}\n```"), "{\"a\":1}");
        assert_eq!(strip_code_fences("{\"a\":1}"), "{\"a\":1}");
    }

    #[test]
    fn finds_the_object_inside_a_preamble() {
        // Told not to, they do it anyway.
        let text = "Here's the scene:\n{\"title\":\"x\"}\nHope that helps!";
        assert_eq!(extract_json_object(text), "{\"title\":\"x\"}");
    }

    #[test]
    fn leaves_text_with_no_object_alone() {
        // So the caller's parse fails on the real text rather than on a
        // truncation of it, which is what reaches the fault's `detail`.
        assert_eq!(
            extract_json_object("I cannot help with that"),
            "I cannot help with that"
        );
    }

    #[test]
    fn escapes_a_literal_newline_inside_a_string() {
        // The gemini-2.5-flash failure: one stray newline in a stage
        // direction threw away an entire scene brief.
        let broken = "{\"did\":\"looks up\nthen frowns\"}";
        assert!(serde_json::from_str::<serde_json::Value>(broken).is_err());
        let fixed = escape_control_chars_in_strings(broken);
        let v: serde_json::Value = serde_json::from_str(&fixed).unwrap();
        assert_eq!(v["did"], "looks up\nthen frowns");
    }

    #[test]
    fn leaves_structural_whitespace_and_escapes_alone() {
        let pretty = "{\n  \"a\": \"say \\\"hi\\\"\"\n}";
        assert_eq!(escape_control_chars_in_strings(pretty), pretty);
        let v: serde_json::Value =
            serde_json::from_str(&escape_control_chars_in_strings(pretty))
                .unwrap();
        assert_eq!(v["a"], "say \"hi\"");
    }

    #[test]
    fn parse_runs_the_repair_only_when_needed() {
        let got: Option<String> = parse_llm_json(
            "```json\n{\"t\":\"a\nb\"}\n```",
            Shape::Object,
            |v| as_text(v.get("t")),
        );
        assert_eq!(got.as_deref(), Some("a\nb"));
    }

    #[test]
    fn a_reply_that_parses_but_is_wrong_is_none_not_a_cast() {
        let got: Option<String> =
            parse_llm_json("{\"other\":1}", Shape::Object, |v| {
                as_text(v.get("t"))
            });
        assert_eq!(got, None);
    }

    #[test]
    fn as_text_treats_blank_as_absent() {
        let v: serde_json::Value =
            serde_json::from_str("{\"a\":\"  \",\"b\":\" x \",\"c\":3}")
                .unwrap();
        assert_eq!(as_text(v.get("a")), None);
        assert_eq!(as_text(v.get("b")).as_deref(), Some("x"));
        assert_eq!(as_text(v.get("c")), None);
        assert_eq!(as_text(None), None);
    }

    #[test]
    fn as_array_never_errors_on_the_wrong_type() {
        let v: serde_json::Value =
            serde_json::from_str("{\"a\":{\"not\":\"a list\"}}").unwrap();
        assert!(as_array(v.get("a")).is_empty());
        assert!(as_array(None).is_empty());
    }
}
