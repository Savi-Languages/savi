use super::*;

// A full card (pitch + core meaning + 3 examples with JP+reading+EN + similar +
// opposites + note + translation + contextual) in JSON runs long once the
// Japanese is tokenized — 1500 truncated it mid-object and the reply failed to
// parse. 3000 gives comfortable headroom.
pub(super) const MAX_TOKENS: u32 = 3000;

/// Explicit regeneration sends the editor text verbatim and never reuses an old
/// completion.
pub(crate) fn regenerate(
    cloud: &Cloud,
    prompt: &str,
) -> Option<CardEnrichment> {
    let reply =
        call_cloud(cloud, user_message(prompt), MAX_TOKENS, "learning")?;
    if reply.truncated {
        return None;
    }
    let card = parse_enrichment(&reply.text)?;
    if card
        .word_in_context
        .as_deref()
        .unwrap_or("")
        .trim()
        .is_empty()
        || card
            .sentence_in_context
            .as_deref()
            .unwrap_or("")
            .trim()
            .is_empty()
    {
        return None;
    }
    Some(card)
}

/// Enrich a card, cached on disk under `cache_dir`. Asks the cloud AI proxy for
/// the card content (quality profile). Returns `None` when the caller isn't
/// signed in, the cloud fails, or the reply doesn't parse — the caller then
/// builds a dictionary-only card. A cache hit skips the network entirely.
#[allow(clippy::too_many_arguments)]
pub fn enrich(
    cloud: &Cloud,
    cache_dir: &Path,
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    glosses: &[String],
    kanji_context: &str,
    prev_lines: &[String],
    next_lines: &[String],
    episode_gist: Option<&str>,
) -> Option<CardEnrichment> {
    // The surrounding scene + the episode gist are part of the input — the same
    // line in a different scene (or episode) gets a different in-context
    // reading, so both key the cache too.
    let key = cache_key(term, sentence, prev_lines, next_lines, episode_gist);
    if let Some(cached) = read_cache(cache_dir, &key) {
        return Some(cached);
    }
    let prompt = build_prompt(
        term,
        reading,
        sentence,
        glosses,
        kanji_context,
        prev_lines,
        next_lines,
        episode_gist,
    );
    let text =
        call_cloud(cloud, user_message(&prompt), MAX_TOKENS, "learning")?.text;
    match parse_enrichment(&text) {
        Some(enriched) => {
            write_cache(cache_dir, &key, &enriched);
            Some(enriched)
        }
        None => {
            // Got a reply but couldn't parse it — log a snippet and fall back.
            let snippet: String = text.chars().take(160).collect();
            eprintln!("savi enrich: unparseable card content: {snippet}");
            None
        }
    }
}

pub(super) fn cache_key(
    term: &str,
    sentence: &str,
    prev: &[String],
    next: &[String],
    episode_gist: Option<&str>,
) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    term.hash(&mut h);
    0u8.hash(&mut h);
    sentence.hash(&mut h);
    0u8.hash(&mut h);
    prev.hash(&mut h);
    0u8.hash(&mut h);
    next.hash(&mut h);
    0u8.hash(&mut h);
    episode_gist.unwrap_or("").hash(&mut h);
    format!("learning-v2-{:016x}", h.finish())
}

pub(super) fn read_cache(dir: &Path, key: &str) -> Option<CardEnrichment> {
    let raw = std::fs::read_to_string(dir.join(format!("{key}.json"))).ok()?;
    serde_json::from_str(&raw).ok()
}

pub(super) fn write_cache(dir: &Path, key: &str, enriched: &CardEnrichment) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    if let Ok(json) = serde_json::to_string(enriched) {
        let _ = std::fs::write(dir.join(format!("{key}.json")), json);
    }
}
