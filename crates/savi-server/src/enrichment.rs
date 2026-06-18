//! Optional AI card enrichment (Lesson 2).
//!
//! A *pure enhancement layer* over the offline dictionary card: when
//! `SAVI_ANTHROPIC_API_KEY` is set, the daemon asks Claude for the word's
//! in-context meaning, a natural sentence translation, and a couple of example
//! sentences — then caches the result on disk by `(term, sentence)` so the
//! same card never costs two calls. When the key is unset, or the call/parse
//! fails, enrichment is simply absent and the card falls back to the
//! dictionary data. Nothing here is ever a hard dependency.
//!
//! NOTE (architecture): savi's CLAUDE.md keeps LLM calls in a separate
//! `services/api` process ("no API keys in the desktop binary"). This module
//! is a deliberate, opt-in, *local* deviation — gated behind an env var the
//! user sets on their own machine. When `services/api` lands, point
//! [`call_anthropic`] at it instead of calling Anthropic directly; the rest of
//! this module (cache + parse + wiring) is unchanged.

use std::path::Path;

use savi_core::card::{CardEnrichment, CardExample};

const MODEL: &str = "claude-haiku-4-5";
const ANTHROPIC_URL: &str = "https://api.anthropic.com/v1/messages";
const MAX_TOKENS: u32 = 600;

/// The enrichment API key from the environment, trimmed. `None` (the default)
/// disables enrichment entirely — the caller then builds a dictionary-only
/// card.
pub fn api_key() -> Option<String> {
    std::env::var("SAVI_ANTHROPIC_API_KEY")
        .ok()
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
}

/// Enrich a card, cached on disk under `cache_dir`. Returns `None` when the
/// call or parse fails (the caller builds a dictionary-only card). A cache hit
/// skips the network entirely.
pub fn enrich(
    api_key: &str,
    cache_dir: &Path,
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    glosses: &[String],
) -> Option<CardEnrichment> {
    let key = cache_key(term, sentence);
    if let Some(cached) = read_cache(cache_dir, &key) {
        return Some(cached);
    }
    let enriched = call_anthropic(api_key, term, reading, sentence, glosses)?;
    write_cache(cache_dir, &key, &enriched);
    Some(enriched)
}

fn call_anthropic(
    api_key: &str,
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    glosses: &[String],
) -> Option<CardEnrichment> {
    let body = serde_json::json!({
        "model": MODEL,
        "max_tokens": MAX_TOKENS,
        "messages": [{ "role": "user", "content": build_prompt(term, reading, sentence, glosses) }],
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

fn build_prompt(term: &str, reading: Option<&str>, sentence: &str, glosses: &[String]) -> String {
    let reading = reading.map(|r| format!(" ({r})")).unwrap_or_default();
    let glosses = if glosses.is_empty() { "(none)".to_string() } else { glosses.join("; ") };
    format!(
        "You are helping a Japanese learner build an Anki flashcard.\n\
         Word: {term}{reading}\n\
         Sentence: {sentence}\n\
         Dictionary glosses: {glosses}\n\n\
         Return ONLY a JSON object (no markdown, no code fences) with keys:\n\
         - \"contextualMeaning\": one concise English sentence on how the word is used in THIS sentence.\n\
         - \"sentenceTranslation\": a natural English translation of the sentence.\n\
         - \"examples\": an array of up to 2 objects {{\"jp\": \"...\", \"en\": \"...\"}} — short, natural\n\
         example sentences using the word.\n\
         Japanese often omits the subject; infer it from the sentence."
    )
}

/// Parse Claude's reply into an enrichment, tolerating a stray ```json fence
/// and missing keys. Returns `None` only when nothing usable came back.
fn parse_enrichment(text: &str) -> Option<CardEnrichment> {
    let cleaned = strip_code_fences(text);
    let v: serde_json::Value = serde_json::from_str(&cleaned).ok()?;

    let str_field = |k: &str| {
        v[k].as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
    };
    let contextual_meaning = str_field("contextualMeaning");
    let sentence_translation = str_field("sentenceTranslation");
    let examples = v["examples"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|e| {
                    let jp = e["jp"].as_str()?.trim();
                    let en = e["en"].as_str()?.trim();
                    if jp.is_empty() || en.is_empty() {
                        return None;
                    }
                    Some(CardExample { jp: jp.to_string(), en: en.to_string() })
                })
                .take(3)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    if contextual_meaning.is_none() && sentence_translation.is_none() && examples.is_empty() {
        return None;
    }
    Some(CardEnrichment { contextual_meaning, sentence_translation, examples })
}

/// Strip a leading/trailing markdown code fence (```json … ```), if present.
fn strip_code_fences(text: &str) -> String {
    let t = text.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).unwrap_or(t);
    let t = t.strip_suffix("```").unwrap_or(t);
    t.trim().to_string()
}

/// A stable-within-a-build cache key over `(term, sentence)`. A miss on a
/// different build is harmless (just a re-fetch).
fn cache_key(term: &str, sentence: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    term.hash(&mut h);
    0u8.hash(&mut h); // separator so ("ab","c") ≠ ("a","bc")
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
    fn parses_a_clean_json_reply() {
        let text = r#"{"contextualMeaning":"staying silent under questioning","sentenceTranslation":"He keeps exercising his right to silence.","examples":[{"jp":"黙秘する","en":"to remain silent"}]}"#;
        let e = parse_enrichment(text).expect("usable");
        assert_eq!(e.contextual_meaning.as_deref(), Some("staying silent under questioning"));
        assert_eq!(e.sentence_translation.as_deref(), Some("He keeps exercising his right to silence."));
        assert_eq!(e.examples.len(), 1);
        assert_eq!(e.examples[0].en, "to remain silent");
    }

    #[test]
    fn tolerates_a_code_fence() {
        let text = "```json\n{\"contextualMeaning\":\"x\"}\n```";
        let e = parse_enrichment(text).expect("usable");
        assert_eq!(e.contextual_meaning.as_deref(), Some("x"));
        assert!(e.examples.is_empty());
    }

    #[test]
    fn empty_or_garbage_yields_none() {
        assert!(parse_enrichment("not json at all").is_none());
        assert!(parse_enrichment(r#"{"unrelated":1}"#).is_none());
        assert!(parse_enrichment(r#"{"examples":[]}"#).is_none());
    }

    #[test]
    fn cache_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let key = cache_key("黙秘", "黙秘を続けています");
        assert!(read_cache(dir.path(), &key).is_none(), "cold cache misses");

        let e = CardEnrichment {
            contextual_meaning: Some("ctx".into()),
            sentence_translation: Some("tr".into()),
            examples: vec![CardExample { jp: "j".into(), en: "e".into() }],
        };
        write_cache(dir.path(), &key, &e);
        assert_eq!(read_cache(dir.path(), &key), Some(e));
    }

    #[test]
    fn cache_key_separates_term_and_sentence() {
        assert_ne!(cache_key("ab", "c"), cache_key("a", "bc"));
    }
}
