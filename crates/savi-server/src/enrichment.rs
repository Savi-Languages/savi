//! Optional AI card enrichment (Lesson 2), modelled on Ondoku's `generateCard`.
//!
//! A *pure enhancement layer* over the offline dictionary card: when an
//! Anthropic key is configured, the daemon asks Claude for the word's pitch,
//! core meaning, examples, similar/opposite words, a cultural note, and the
//! in-context reading — then caches the result on disk by `(term, sentence)`
//! so the same card never costs two calls. With no key, or on any failure, the
//! card falls back to the dictionary data. Nothing here is ever a hard
//! dependency.
//!
//! Key resolution (so you don't have to edit the launchd plist): the env var
//! `SAVI_ANTHROPIC_API_KEY`, else a `.anthropic-key` file in the library dir.
//!
//! Architecture note: savi's CLAUDE.md keeps LLM calls in a future
//! `services/api` process ("no API keys in the desktop binary"). This is a
//! deliberate, opt-in, local deviation; point [`call_anthropic`] at that
//! service once it exists — the cache + parse + wiring stay unchanged.

use std::path::Path;

use savi_core::card::CardEnrichment;

const MODEL: &str = "claude-haiku-4-5-20251001";
const ANTHROPIC_URL: &str = "https://api.anthropic.com/v1/messages";
const MAX_TOKENS: u32 = 1500;

/// The Anthropic key from the environment or a `<library>/.anthropic-key`
/// file, trimmed. `None` disables enrichment (the card is then dictionary-only).
pub fn api_key(library_dir: &Path) -> Option<String> {
    if let Ok(k) = std::env::var("SAVI_ANTHROPIC_API_KEY") {
        let k = k.trim().to_string();
        if !k.is_empty() {
            return Some(k);
        }
    }
    std::fs::read_to_string(library_dir.join(".anthropic-key"))
        .ok()
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
}

/// Enrich a card, cached on disk under `cache_dir`. Returns `None` when the
/// call or parse fails — the caller then builds a dictionary-only card. A
/// cache hit skips the network entirely.
#[allow(clippy::too_many_arguments)]
pub fn enrich(
    api_key: &str,
    cache_dir: &Path,
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    glosses: &[String],
    kanji_context: &str,
) -> Option<CardEnrichment> {
    let key = cache_key(term, sentence);
    if let Some(cached) = read_cache(cache_dir, &key) {
        return Some(cached);
    }
    let enriched = call_anthropic(api_key, term, reading, sentence, glosses, kanji_context)?;
    write_cache(cache_dir, &key, &enriched);
    Some(enriched)
}

fn call_anthropic(
    api_key: &str,
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    glosses: &[String],
    kanji_context: &str,
) -> Option<CardEnrichment> {
    let body = serde_json::json!({
        "model": MODEL,
        "max_tokens": MAX_TOKENS,
        "messages": [{ "role": "user", "content": build_prompt(term, reading, sentence, glosses, kanji_context) }],
    });
    let resp: serde_json::Value = ureq::post(ANTHROPIC_URL)
        .set("x-api-key", api_key)
        .set("anthropic-version", "2023-06-01")
        .set("content-type", "application/json")
        .send_json(body)
        .ok()?
        .into_json()
        .ok()?;
    let text = resp["content"][0]["text"].as_str()?;
    parse_enrichment(text)
}

fn build_prompt(
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    glosses: &[String],
    kanji_context: &str,
) -> String {
    let reading = reading.map(|r| format!("\nReading: {r}")).unwrap_or_default();
    let meanings = if glosses.is_empty() { "(none)".to_string() } else { glosses.join("; ") };
    let kanji = if kanji_context.is_empty() {
        String::new()
    } else {
        format!("\nKanji breakdown:\n{kanji_context}")
    };
    format!(
        "You are a Japanese language card generator. Generate a rich Anki card back for the word below.\n\n\
         Word: {term}{reading}\n\
         Dictionary meanings: {meanings}{kanji}\n\
         Context sentence: {sentence}\n\n\
         Output ONLY a JSON object (no markdown, no code fences) with these exact keys:\n\
         {{\n\
         \"pitch_display\": \"e.g. 【LHHHHL】 (heiban) — empty string if unknown\",\n\
         \"core_meaning\": \"2-3 sentence explanation including nuance and usage context\",\n\
         \"metaphorical\": \"any metaphorical or extended usage, empty string if none\",\n\
         \"examples\": [{{\"jp\": \"日本語の例文\", \"reading\": \"ひらがな reading\", \"en\": \"English translation\"}}],\n\
         \"similar\": [{{\"word\": \"類語\", \"reading\": \"reading\", \"meaning\": \"brief meaning\"}}],\n\
         \"opposites\": [{{\"word\": \"対語\", \"reading\": \"reading\", \"meaning\": \"brief meaning\"}}],\n\
         \"interesting\": \"one interesting cultural/linguistic note, empty string if none\",\n\
         \"sentence_translation\": \"natural English translation of the context sentence\",\n\
         \"contextual_meaning\": \"how this specific word is used in THIS sentence — nuance/tone that adds to the dictionary definition. Empty string if the dictionary meaning is sufficient.\"\n\
         }}\n\n\
         Provide 3 natural example sentences. Keep similar/opposites to 2-3 items each. \
         Japanese often omits the subject; infer it from the sentence."
    )
}

/// Parse Claude's reply straight into a [`CardEnrichment`] (its field names
/// match the prompt keys), tolerating a stray ```json fence and missing keys,
/// then clean it. Returns `None` when nothing usable came back.
fn parse_enrichment(text: &str) -> Option<CardEnrichment> {
    let cleaned = strip_code_fences(text);
    let parsed: CardEnrichment = serde_json::from_str(&cleaned).ok()?;
    clean(parsed)
}

/// Trim empty strings to `None`, drop blank examples/related, and return `None`
/// if nothing useful survives.
fn clean(mut e: CardEnrichment) -> Option<CardEnrichment> {
    let opt = |o: Option<String>| o.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    e.pitch_display = opt(e.pitch_display);
    e.core_meaning = opt(e.core_meaning);
    e.metaphorical = opt(e.metaphorical);
    e.interesting = opt(e.interesting);
    e.sentence_translation = opt(e.sentence_translation);
    e.contextual_meaning = opt(e.contextual_meaning);
    e.examples.retain(|x| !x.jp.trim().is_empty() && !x.en.trim().is_empty());
    e.examples.truncate(3);
    e.similar.retain(|r| !r.word.trim().is_empty());
    e.opposites.retain(|r| !r.word.trim().is_empty());

    let has_anything = e.pitch_display.is_some()
        || e.core_meaning.is_some()
        || e.metaphorical.is_some()
        || e.interesting.is_some()
        || e.sentence_translation.is_some()
        || e.contextual_meaning.is_some()
        || !e.examples.is_empty()
        || !e.similar.is_empty()
        || !e.opposites.is_empty();
    has_anything.then_some(e)
}

/// Strip a leading/trailing markdown code fence (```json … ```), if present.
fn strip_code_fences(text: &str) -> String {
    let t = text.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).unwrap_or(t);
    let t = t.strip_suffix("```").unwrap_or(t);
    t.trim().to_string()
}

/// A stable-within-a-build cache key over `(term, sentence)`.
fn cache_key(term: &str, sentence: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    term.hash(&mut h);
    0u8.hash(&mut h);
    sentence.hash(&mut h);
    format!("{:016x}", h.finish())
}

fn read_cache(dir: &Path, key: &str) -> Option<CardEnrichment> {
    let raw = std::fs::read_to_string(dir.join(format!("{key}.json"))).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_cache(dir: &Path, key: &str, enriched: &CardEnrichment) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    if let Ok(json) = serde_json::to_string(enriched) {
        let _ = std::fs::write(dir.join(format!("{key}.json")), json);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_full_rich_reply() {
        let text = r#"{
            "pitch_display": "【LHL】 (nakadaka)",
            "core_meaning": "the right to remain silent",
            "metaphorical": "",
            "examples": [{"jp":"黙秘する","reading":"もくひする","en":"to remain silent"}],
            "similar": [{"word":"沈黙","reading":"ちんもく","meaning":"silence"}],
            "opposites": [{"word":"自白","reading":"じはく","meaning":"confession"}],
            "interesting": "a legal term",
            "sentence_translation": "He stays silent.",
            "contextual_meaning": "refusing to answer"
        }"#;
        let e = parse_enrichment(text).expect("usable");
        assert_eq!(e.pitch_display.as_deref(), Some("【LHL】 (nakadaka)"));
        assert_eq!(e.core_meaning.as_deref(), Some("the right to remain silent"));
        assert!(e.metaphorical.is_none(), "empty string trims to None");
        assert_eq!(e.examples.len(), 1);
        assert_eq!(e.examples[0].reading, "もくひする");
        assert_eq!(e.similar.len(), 1);
        assert_eq!(e.opposites[0].word, "自白");
    }

    #[test]
    fn tolerates_a_code_fence_and_drops_blank_items() {
        let text = "```json\n{\"core_meaning\":\"x\",\"examples\":[{\"jp\":\"\",\"en\":\"\"},{\"jp\":\"あ\",\"en\":\"a\"}]}\n```";
        let e = parse_enrichment(text).expect("usable");
        assert_eq!(e.core_meaning.as_deref(), Some("x"));
        assert_eq!(e.examples.len(), 1, "the blank example is dropped");
        assert_eq!(e.examples[0].jp, "あ");
    }

    #[test]
    fn empty_or_contentless_yields_none() {
        assert!(parse_enrichment("not json").is_none());
        assert!(parse_enrichment(r#"{"unrelated":1}"#).is_none());
        assert!(parse_enrichment(r#"{"core_meaning":"","examples":[]}"#).is_none());
    }

    #[test]
    fn cache_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let key = cache_key("黙秘", "黙秘を続けています");
        assert!(read_cache(dir.path(), &key).is_none());
        let e = parse_enrichment(r#"{"core_meaning":"x"}"#).unwrap();
        write_cache(dir.path(), &key, &e);
        assert_eq!(read_cache(dir.path(), &key), Some(e));
    }
}
