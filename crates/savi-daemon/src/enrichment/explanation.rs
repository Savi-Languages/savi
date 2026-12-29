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
/// Cached on disk by (term, sentence, scene), **except when the reply was
/// truncated** (see below). The "fast" profile is used (this is interactive —
/// fires on a word tap). `None` when the caller isn't signed in or the cloud
/// fails.
#[allow(clippy::too_many_arguments)]
pub fn explain_word(
    cloud: &Cloud,
    cache_dir: &Path,
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    prev_lines: &[String],
    next_lines: &[String],
    episode_gist: Option<&str>,
) -> Option<String> {
    if term.trim().is_empty() || sentence.trim().is_empty() {
        return None;
    }
    let key =
        explain_cache_key(term, sentence, prev_lines, next_lines, episode_gist);
    if let Some(cached) = read_explain_cache(cache_dir, &key) {
        return Some(cached);
    }
    // Interactive (fires on a tap) → "fast" profile (Groq/Cerebras first).
    let prompt = build_explain_prompt(
        term,
        reading,
        sentence,
        prev_lines,
        next_lines,
        episode_gist,
    );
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

/// A teaching prompt: explain one word in the context of its sentence, the way
/// a patient sensei would — grounded in this exact line, not a generic gloss.
fn build_explain_prompt(
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    prev_lines: &[String],
    next_lines: &[String],
    episode_gist: Option<&str>,
) -> String {
    let reading_part = reading.map(|r| format!("（{r}）")).unwrap_or_default();
    let mut ctx = String::new();
    if let Some(g) = episode_gist {
        if !g.trim().is_empty() {
            ctx.push_str(&format!("\nEpisode context: {}\n", g.trim()));
        }
    }
    if !prev_lines.is_empty() || !next_lines.is_empty() {
        ctx.push_str("\nSurrounding dialogue:\n");
        for l in prev_lines {
            ctx.push_str(&format!("  {l}\n"));
        }
        ctx.push_str(&format!("→ {sentence}\n"));
        for l in next_lines {
            ctx.push_str(&format!("  {l}\n"));
        }
    }
    format!(
        "You are an expert Japanese tutor. Explain how 「{term}」{reading_part} \
         works in \
         THIS line:\n\n「{sentence}」\n{ctx}\n\
         Be concise but complete. In 2-3 sentences of flowing prose (about 60 \
          words, max \
         80; no lists, headings, or markdown), cover all three: what it means \
          HERE beyond \
         the dictionary gloss; its grammatical role — and if it is a particle, \
          set phrase, \
         or grammar pattern, name the pattern; and the nuance, or why the \
          speaker chose it. \
         Pack it tight — every clause earns its place, no filler or restating \
          the obvious. \
         Output only the explanation."
    )
}

fn explain_cache_key(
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
    format!("exp-{:016x}", h.finish())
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
