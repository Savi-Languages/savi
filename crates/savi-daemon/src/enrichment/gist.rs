use super::*;

// A whole episode's transcript can run long (~1200 lines). For the episode-gist
// call we sample it down to this many characters, spread evenly across the
// episode, so the summary covers the whole arc yet fits any provider's context.
pub(super) const MAX_TRANSCRIPT_CHARS: usize = 16_000;

/// Summarize a whole-episode transcript into a short gist (setting, characters,
/// overall situation), cached on disk by transcript content. One cloud call,
/// reused by every card in the episode, so the scene-level lens can reason
/// about the episode arc — not just the ±N surrounding lines. `None` when the
/// caller isn't signed in, the cloud fails, or the transcript is too short to
/// summarize.
pub fn episode_gist(
    cloud: &Cloud,
    cache_dir: &Path,
    lines: &[String],
) -> Option<String> {
    if lines.len() < 10 {
        return None;
    }
    let key = gist_cache_key(lines);
    if let Some(cached) = read_gist_cache(cache_dir, &key) {
        return Some(cached);
    }
    let prompt = build_gist_prompt(&condense_transcript(lines));
    let reply =
        call_cloud(cloud, user_message(&prompt), MAX_TOKENS, "learning")?;
    let gist = reply.text.trim().to_string();
    if gist.is_empty() {
        return None;
    }
    // Same rule as `explain_word`: show it, never persist it. This one matters
    // more, not less — unlike an explanation (which fails one word at a time),
    // the gist is fed into `build_explain_prompt`, `build_segment_prompt` and
    // `build_prompt`, so a cached fragment silently degrades the context of
    // every explain, segment and enrichment call for this episode, forever.
    // `gist_cache_key` is derived from the transcript, so the bad key is
    // stable.
    if reply.truncated {
        eprintln!(
            "savi ai: episode gist hit the {MAX_TOKENS}-token ceiling — \
             returning it uncached"
        );
        return Some(gist);
    }
    write_gist_cache(cache_dir, &key, &gist);
    Some(gist)
}

fn build_gist_prompt(transcript: &str) -> String {
    format!(
        "You are summarizing a Japanese TV episode for a language learner. The \
         subtitle transcript below may include speaker names in parentheses \
          and \
         furigana readings in parentheses. In 3-5 plain sentences, describe \
          the \
         setting, the main characters and their relationships, and the overall \
         situation or arc of the episode. This is background to help explain \
          what \
         characters imply in individual lines. Output only the summary, no \
          preamble.\n\n\
         Transcript:\n{transcript}"
    )
}

/// Join transcript lines for the gist prompt, evenly sampling down to a char
/// budget when the episode is long — so the summary still covers the whole arc
/// (not just the opening) while fitting any provider's context window.
pub(super) fn condense_transcript(lines: &[String]) -> String {
    let total: usize = lines.iter().map(|l| l.chars().count() + 1).sum();
    if total <= MAX_TRANSCRIPT_CHARS || lines.is_empty() {
        return lines.join("\n");
    }
    let keep = (lines.len() * MAX_TRANSCRIPT_CHARS / total).max(1);
    let stride = (lines.len() / keep).max(1);
    lines
        .iter()
        .step_by(stride)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n")
}

fn gist_cache_key(lines: &[String]) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    lines.hash(&mut h);
    format!("gist-learning-v2-{:016x}", h.finish())
}

fn read_gist_cache(dir: &Path, key: &str) -> Option<String> {
    std::fs::read_to_string(dir.join(format!("{key}.txt")))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn write_gist_cache(dir: &Path, key: &str, gist: &str) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let _ = std::fs::write(dir.join(format!("{key}.txt")), gist);
}

// ── AI context-aware line segmentation ──────────────────────────────────────
