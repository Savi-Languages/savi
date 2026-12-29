use super::*;

// A 2-3 sentence in-context explanation of one word. This is a CIRCUIT BREAKER,
// not a length control: the prompt is what makes the answer concise, and a
// too-tight ceiling doesn't shorten the model — it cuts it off mid-sentence.
// The budget must still clear an ~80-word answer that may name a Japanese
// grammar pattern (kanji costs more tokens than Latin script), plus whatever
// reasoning the serving model emits — the "fast" profile only puts
// Groq/Cerebras first WHEN THEY ARE CONFIGURED, so this call can land on a
// thinking model like gemini-2.5-flash whose reasoning counts against the same
// budget. Truncation is detected (`truncated` from the cloud) and, critically,
// never cached — see `explain_word`.
const EXPLAIN_MAX_TOKENS: u32 = 450;

/// A tutor-style explanation of ONE word as used in a specific sentence — what
/// it means HERE, its grammatical role, and its nuance, in 2-3 sentences.
/// Cached by the complete prompt, **except when the reply was
/// truncated** (see below). The "fast" profile is used (this is interactive —
/// fires on a word tap). `None` when the caller isn't signed in or the cloud
/// fails.
pub fn explain_word(
    cloud: &Cloud,
    cache_dir: &Path,
    selected: &Selection,
    prev_lines: &[String],
    next_lines: &[String],
    episode_gist: Option<&str>,
) -> Option<String> {
    let term = &selected.term;
    let prompt = selected.prompt(prev_lines, next_lines, episode_gist)?;
    let key = selection::cache_key(&prompt);
    if let Some(cached) = read_explain_cache(cache_dir, &key) {
        return Some(cached);
    }
    // Interactive (fires on a tap) → "fast" profile (Groq/Cerebras first).
    let reply =
        call_cloud(cloud, user_message(&prompt), EXPLAIN_MAX_TOKENS, "fast")?;
    let explanation = reply.text.trim().to_string();
    if explanation.is_empty() {
        return None;
    }
    // Show a truncated explanation but NEVER cache it. The cache has no TTL and
    // no invalidation, so writing a fragment here would serve that
    // half-sentence for this word forever; leaving it out means the next tap
    // simply retries.
    if reply.truncated {
        eprintln!(
            "savi ai: explanation for {term:?} hit the \
             {EXPLAIN_MAX_TOKENS}-token ceiling — \
             returning it uncached"
        );
        return Some(explanation);
    }
    write_explain_cache(cache_dir, &key, &explanation);
    Some(explanation)
}

fn read_explain_cache(dir: &Path, key: &str) -> Option<String> {
    std::fs::read_to_string(dir.join(format!("{key}.txt")))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn write_explain_cache(dir: &Path, key: &str, text: &str) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let _ = std::fs::write(dir.join(format!("{key}.txt")), text);
}
