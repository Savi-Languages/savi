use super::*;

// One line of segmentation chunks is far smaller than a full card — a tighter
// budget keeps the per-hover segmentation call cheap and fast.
const SEGMENT_MAX_TOKENS: u32 = 1200;

/// One context-resolved chunk of a line: the surface exactly as it appears, a
/// hiragana reading, the meaning IN THIS sentence, and the grammatical role.
/// Serialized camelCase — carries the `AnnotatedToken` triple ({text, reading,
/// lemma}) the extension already consumes, plus the AI gloss/grammar the popup
/// shows. The verb side (lemma) still drives the JMdict lookup.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentChunk {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lemma: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gloss: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grammar: Option<String>,
}

/// The raw per-chunk shape the model returns (before validation).
#[derive(Debug, Clone, serde::Deserialize)]
pub(super) struct RawSegment {
    #[serde(default)]
    pub(super) surface: String,
    #[serde(default)]
    pub(super) reading: Option<String>,
    #[serde(default)]
    pub(super) lemma: Option<String>,
    #[serde(default)]
    pub(super) meaning: Option<String>,
    #[serde(default)]
    pub(super) grammar: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
struct RawSegmentation {
    #[serde(default)]
    chunks: Vec<RawSegment>,
}

/// Context-aware segmentation of ONE line. Returns validated chunks, or `None`
/// when the caller isn't signed in, the cloud fails / parses badly, OR the
/// returned surfaces don't reconcile with the line (the offset invariant). The
/// caller falls back to rule-based tokens on `None`. Cached on disk by
/// (line, neighbors, gist) so a line is paid for once.
#[allow(clippy::too_many_arguments)]
pub fn segment_line(
    cloud: &Cloud,
    cache_dir: &Path,
    lang: &str,
    line: &str,
    prev_lines: &[String],
    next_lines: &[String],
    episode_gist: Option<&str>,
    analyzer: &dyn Analyzer,
) -> Option<Vec<SegmentChunk>> {
    if lang != "ja" {
        return None; // only Japanese is segmented today
    }
    let key = segment_cache_key(line, prev_lines, next_lines, episode_gist);
    if let Some(cached) = read_segment_cache(cache_dir, &key) {
        return Some(cached);
    }
    // Segmentation is interactive (fires on a word tap) → the "fast" profile
    // tells the cloud to prefer Groq/Cerebras (sub-second) over
    // qwen/OpenRouter.
    let prompt =
        build_segment_prompt(line, prev_lines, next_lines, episode_gist);
    let text =
        call_cloud(cloud, user_message(&prompt), SEGMENT_MAX_TOKENS, "fast")?
            .text;
    let mut raw = match parse_segmentation(&text) {
        Some(raw) => raw,
        None => {
            let snippet: String = text.chars().take(160).collect();
            eprintln!("savi segment: unparseable content: {snippet}");
            return None;
        }
    };
    // Validate the surfaces reproduce the line (offset invariant). A
    // hallucinated boundary is rejected here → fall back to rule-based tokens.
    let reconciled = reconcile_model_split(line, &mut raw)?;
    let chunks = finalize_chunks(reconciled, &raw, analyzer);
    write_segment_cache(cache_dir, &key, &chunks);
    Some(chunks)
}

fn reconcile_model_split(
    line: &str,
    raw: &mut [RawSegment],
) -> Option<Vec<crate::annotate::AnnotatedToken>> {
    let exact = |segments: &[RawSegment]| {
        let chunks = segments
            .iter()
            .map(|c| RawChunk {
                surface: c.surface.clone(),
                reading: None,
                lemma: c.lemma.clone().filter(|s| !s.is_empty()),
            })
            .collect();
        reconcile_surfaces(line, chunks)
    };
    if let Some(tokens) = exact(raw) {
        return Some(tokens);
    }
    let surfaces = raw.iter().map(|chunk| chunk.surface.as_str());
    let changes = match caption_substitutions(line, surfaces) {
        Ok(changes) => changes,
        Err((index, cursor)) => {
            let surface = raw.get(index).map(|c| c.surface.as_str());
            eprintln!(
                "savi segment: unmatched surface {:?} at caption byte {cursor}",
                surface.unwrap_or("<end>")
            );
            return None;
        }
    };
    for (index, span) in changes {
        let original = &line[span.clone()];
        eprintln!(
            "savi segment: model {:?} matched caption {:?} at byte {}",
            raw[index].surface, original, span.start
        );
        // Keep model readings and glosses attached to the original caption.
        // The existing exact gate still validates the final displayed text.
        raw[index].surface = original.to_owned();
    }
    exact(raw)
}

/// Map the reconciled tokens (which may include spliced whitespace gaps) back
/// to the model's chunks IN ORDER, attaching each chunk's contextual
/// gloss/grammar and resolving its reading (AI reading preferred, else
/// regenerated for kanji).
fn finalize_chunks(
    reconciled: Vec<crate::annotate::AnnotatedToken>,
    raw: &[RawSegment],
    analyzer: &dyn Analyzer,
) -> Vec<SegmentChunk> {
    let mut out = Vec::with_capacity(reconciled.len());
    let mut ri = 0; // next raw chunk to consume
    for tok in reconciled {
        // A reconciled token is a real chunk when it matches the next raw
        // surface; otherwise it's a spliced gap (dropped whitespace) → inert,
        // no gloss.
        if raw.get(ri).map(|r| r.surface == tok.text).unwrap_or(false) {
            let r = &raw[ri];
            ri += 1;
            let opt = |o: &Option<String>| {
                o.as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
            };
            out.push(SegmentChunk {
                reading: chunk_reading(
                    &tok.text,
                    r.reading.as_deref(),
                    analyzer,
                ),
                lemma: tok.lemma.or_else(|| opt(&r.lemma)),
                gloss: opt(&r.meaning),
                grammar: opt(&r.grammar),
                text: tok.text,
            });
        } else {
            out.push(SegmentChunk {
                text: tok.text,
                reading: None,
                lemma: None,
                gloss: None,
                grammar: None,
            });
        }
    }
    out
}

/// Resolve a chunk's hiragana reading: prefer the AI's contextual reading (it
/// knows は = "wa"), normalized to hiragana; else, only for kanji-bearing
/// chunks, regenerate from the analyzer so furigana never goes blank.
fn chunk_reading(
    text: &str,
    ai_reading: Option<&str>,
    analyzer: &dyn Analyzer,
) -> Option<String> {
    if let Some(r) = ai_reading.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(kata_to_hira(r));
    }
    if !contains_kanji(text) {
        return None;
    }
    let regen: String = annotate_line(analyzer, text)
        .into_iter()
        .map(|t| t.reading.unwrap_or(t.text))
        .collect();
    (!regen.is_empty()).then_some(regen)
}

pub(super) fn build_segment_prompt(
    line: &str,
    prev_lines: &[String],
    next_lines: &[String],
    episode_gist: Option<&str>,
) -> String {
    let episode = episode_gist
        .map(str::trim)
        .filter(|g| !g.is_empty())
        .map(|g| format!("Episode context (overall gist):\n{g}\n\n"))
        .unwrap_or_default();
    let dialogue = format_dialogue(line, prev_lines, next_lines);
    format!(
        "You are segmenting ONE Japanese subtitle line into meaning units for \
         a \
         learner, using the whole sentence (and the scene) to resolve \
          AMBIGUOUS \
         boundaries a rule-based tokenizer gets wrong.\n\n\
         Segment by MEANING, not by grammar-school morphemes:\n\
         - でも at the START of a sentence is the conjunction \"but / however\" \
          — ONE \
           chunk. But 本でも is 本 + で + も (\"even with a book\") — keep で and も \
           separate. Decide from THIS sentence.\n\
         - は as a topic marker is its own chunk (role: particle, read \"wa\"), \
          never \
           the noun 葉 \"leaf\".\n\
         - Resolve particle runs (では, には, ても, でも) by what the sentence means \
          here.\n\n\
         HARD REQUIREMENT — the `surface` fields, concatenated IN ORDER, MUST \
         reproduce the line EXACTLY: every kana, kanji, space, and punctuation \
          mark, \
         with nothing added, dropped, translated, or reordered. If unsure, \
          prefer the \
         literal split that still concatenates back.\n\n\
         Output ONLY a JSON object (no markdown, no code fences):\n\
         {{\"chunks\": [\n\
         {{\"surface\": \"<exact substring of the line>\", \"reading\": \
          \"<hiragana; for \
           kana-only or punctuation, repeat the surface>\", \"lemma\": \
            \"<dictionary form, \
           or the surface if uninflected>\", \"meaning\": \"<meaning IN THIS \
            sentence, \
           short>\", \"grammar\": \"<role here, e.g. 'conjunction (but)', \
            'topic particle', \
           'で + も: even with'>\"}}\n\
         ]}}\n\n\
         {episode}{dialogue}"
    )
}

/// Parse the model's reply into raw chunks (pre-validation), reusing the same
/// JSON salvage as the card enrichment (code-fence + control-char tolerant).
pub(super) fn parse_segmentation(text: &str) -> Option<Vec<RawSegment>> {
    let cleaned = model_json(text);
    let parsed: RawSegmentation = serde_json::from_str(&cleaned).ok()?;
    let chunks: Vec<RawSegment> = parsed
        .chunks
        .into_iter()
        .filter(|c| !c.surface.trim().is_empty())
        .collect();
    (!chunks.is_empty()).then_some(chunks)
}

pub(super) fn segment_cache_key(
    line: &str,
    prev: &[String],
    next: &[String],
    episode_gist: Option<&str>,
) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    line.hash(&mut h);
    0u8.hash(&mut h);
    prev.hash(&mut h);
    0u8.hash(&mut h);
    next.hash(&mut h);
    0u8.hash(&mut h);
    episode_gist.unwrap_or("").hash(&mut h);
    format!("seg-{:016x}", h.finish())
}

pub(super) fn read_segment_cache(
    dir: &Path,
    key: &str,
) -> Option<Vec<SegmentChunk>> {
    let raw = std::fs::read_to_string(dir.join(format!("{key}.json"))).ok()?;
    serde_json::from_str(&raw).ok()
}

pub(super) fn write_segment_cache(
    dir: &Path,
    key: &str,
    chunks: &[SegmentChunk],
) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    if let Ok(json) = serde_json::to_string(chunks) {
        let _ = std::fs::write(dir.join(format!("{key}.json")), json);
    }
}
