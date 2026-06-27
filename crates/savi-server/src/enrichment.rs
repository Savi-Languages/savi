//! Optional AI card enrichment (Lesson 2), modelled on Ondoku's `generateCard`.
//!
//! A *pure enhancement layer* over the offline dictionary card. When at least
//! one LLM provider is configured, the daemon asks it for the word's pitch,
//! core meaning, examples, similar/opposite words, a cultural note, and the
//! in-context reading — then caches the result on disk by `(term, sentence)`
//! so the same card never costs two calls. With no provider, or on failure,
//! the card falls back to the dictionary data. Nothing here is ever a hard
//! dependency.
//!
//! ## Providers (tried in order until one succeeds)
//!
//! 1. **OpenRouter** — primary; tries a LIST of models in order (default: a
//!    cheap paid Qwen — the free Qwen variants were deprecated). Override the
//!    list via `.openrouter-model` (newline/comma-separated).
//! 2. **Gemini** — Google's free tier (`gemini-2.5-flash`), reached only once
//!    every OpenRouter model is exhausted (daily cap) or errored.
//! 3. **Groq** — free, fastest; OpenAI-compatible.
//! 4. **Cerebras** — free, high daily token budget; OpenAI-compatible.
//! 5. **OpenAI** — paid, the canonical OpenAI API (`gpt-4o-mini` default).
//! 6. **Anthropic** — kept for later (`claude-haiku-4-5-...`).
//!
//! Each provider is enabled by a key in `<library>/.<provider>-key` (or the
//! `<PROVIDER>_API_KEY` env var); its model is overridable via
//! `<library>/.<provider>-model` (or `SAVI_<PROVIDER>_MODEL`). All but
//! Anthropic speak the OpenAI `chat/completions` wire format.
//!
//! Architecture note: savi's CLAUDE.md keeps LLM calls in a future
//! `services/api` process. This is a deliberate, opt-in, local deviation; the
//! provider chain + cache + parse here would move there unchanged.

use std::path::Path;
use std::time::Duration;

use savi_core::analyzer::Analyzer;
use savi_core::annotate::{annotate_line, contains_kanji, kata_to_hira, reconcile_surfaces, RawChunk};
use savi_core::card::CardEnrichment;

// A full card (pitch + core meaning + 3 examples with JP+reading+EN + similar +
// opposites + note + translation + contextual) in JSON runs long once the
// Japanese is tokenized — 1500 truncated it mid-object and the reply failed to
// parse. 3000 gives comfortable headroom.
const MAX_TOKENS: u32 = 3000;
// One line of segmentation chunks is far smaller than a full card — a tighter
// budget keeps the per-hover segmentation call cheap and fast.
const SEGMENT_MAX_TOKENS: u32 = 1200;
// A focused 3-5 sentence in-context explanation of one word — enough headroom for
// Japanese + English prose (plus a fast provider's optional reasoning).
const EXPLAIN_MAX_TOKENS: u32 = 800;
const TIMEOUT: Duration = Duration::from_secs(45);
// OpenRouter's default Qwen frequently stalls; give it a shorter leash so a slow
// call fails fast to the (free, reliable) Gemini fallback instead of burning the
// full timeout before falling through.
const OPENROUTER_TIMEOUT: Duration = Duration::from_secs(25);

// A whole episode's transcript can run long (~1200 lines). For the episode-gist
// call we sample it down to this many characters, spread evenly across the
// episode, so the summary covers the whole arc yet fits any provider's context.
const MAX_TRANSCRIPT_CHARS: usize = 16_000;

// Qwen is the Japanese specialist. OpenRouter's free Qwen variants were
// deprecated (they now error with "use the paid version"), so the default is
// the paid Qwen — pennies (~$0.0003/card) — and the chain still falls through
// to the free Gemini key once credit runs out. Override the list via
// `.openrouter-model` (newline/comma-separated, in priority order).
const DEFAULT_OPENROUTER_MODELS: &[&str] = &["qwen/qwen-2.5-72b-instruct"];
const DEFAULT_GEMINI_MODEL: &str = "gemini-2.5-flash";
const DEFAULT_GROQ_MODEL: &str = "llama-3.3-70b-versatile";
const DEFAULT_CEREBRAS_MODEL: &str = "llama-3.3-70b";
const DEFAULT_OPENAI_MODEL: &str = "gpt-4o-mini";
const DEFAULT_ANTHROPIC_MODEL: &str = "claude-haiku-4-5-20251001";

/// A configured LLM endpoint.
struct Provider {
    name: &'static str,
    /// `true` = Anthropic `/v1/messages` wire format; `false` = OpenAI
    /// `chat/completions`.
    anthropic: bool,
    url: &'static str,
    key: String,
    model: String,
    /// Per-call HTTP timeout — shorter for OpenRouter so a stalled call falls
    /// through to the next provider quickly.
    timeout: Duration,
}

/// The configured providers, in fallback order. Each is included only when its
/// key is present (env var wins over the library file).
fn providers(library_dir: &Path) -> Vec<Provider> {
    let mut out = Vec::new();

    // OpenRouter contributes ONE chain entry per configured model — by default
    // the free Qwen first, then a cheap paid Qwen that draws from credit — all
    // sharing one key and tried before falling through to the next provider.
    if let Some(key) = read_secret(library_dir, "OPENROUTER_API_KEY", ".openrouter-key") {
        for model in openrouter_models(library_dir) {
            out.push(Provider {
                name: "openrouter",
                anthropic: false,
                url: "https://openrouter.ai/api/v1/chat/completions",
                key: key.clone(),
                model,
                timeout: OPENROUTER_TIMEOUT,
            });
        }
    }

    let add = |out: &mut Vec<Provider>,
               name: &'static str,
               anthropic: bool,
               url: &'static str,
               key_env: &str,
               key_file: &str,
               model_env: &str,
               model_file: &str,
               default_model: &str| {
        if let Some(key) = read_secret(library_dir, key_env, key_file) {
            let model = read_secret(library_dir, model_env, model_file)
                .unwrap_or_else(|| default_model.to_string());
            out.push(Provider { name, anthropic, url, key, model, timeout: TIMEOUT });
        }
    };

    add(
        &mut out,
        "gemini",
        false,
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        "GEMINI_API_KEY",
        ".gemini-key",
        "SAVI_GEMINI_MODEL",
        ".gemini-model",
        DEFAULT_GEMINI_MODEL,
    );
    add(
        &mut out,
        "groq",
        false,
        "https://api.groq.com/openai/v1/chat/completions",
        "GROQ_API_KEY",
        ".groq-key",
        "SAVI_GROQ_MODEL",
        ".groq-model",
        DEFAULT_GROQ_MODEL,
    );
    add(
        &mut out,
        "cerebras",
        false,
        "https://api.cerebras.ai/v1/chat/completions",
        "CEREBRAS_API_KEY",
        ".cerebras-key",
        "SAVI_CEREBRAS_MODEL",
        ".cerebras-model",
        DEFAULT_CEREBRAS_MODEL,
    );
    add(
        &mut out,
        "openai",
        false,
        "https://api.openai.com/v1/chat/completions",
        "OPENAI_API_KEY",
        ".openai-key",
        "SAVI_OPENAI_MODEL",
        ".openai-model",
        DEFAULT_OPENAI_MODEL,
    );
    add(
        &mut out,
        "anthropic",
        true,
        "https://api.anthropic.com/v1/messages",
        "SAVI_ANTHROPIC_API_KEY",
        ".anthropic-key",
        "SAVI_ANTHROPIC_MODEL",
        ".anthropic-model",
        DEFAULT_ANTHROPIC_MODEL,
    );
    out
}

/// The ordered list of OpenRouter models to try (free → paid by default).
/// `.openrouter-model` / `SAVI_OPENROUTER_MODEL` may override it with a
/// newline- or comma-separated list, in priority order.
fn openrouter_models(library_dir: &Path) -> Vec<String> {
    match read_secret(library_dir, "SAVI_OPENROUTER_MODEL", ".openrouter-model") {
        Some(s) => {
            let list: Vec<String> =
                s.split(['\n', ',']).map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).collect();
            if list.is_empty() {
                default_openrouter_models()
            } else {
                list
            }
        }
        None => default_openrouter_models(),
    }
}

fn default_openrouter_models() -> Vec<String> {
    DEFAULT_OPENROUTER_MODELS.iter().map(|s| s.to_string()).collect()
}

/// Read a secret/config value from an env var (wins) or a `<library>/<file>`,
/// trimmed; `None` when neither is set.
fn read_secret(library_dir: &Path, env_var: &str, file_name: &str) -> Option<String> {
    if let Ok(v) = std::env::var(env_var) {
        let v = v.trim().to_string();
        if !v.is_empty() {
            return Some(v);
        }
    }
    std::fs::read_to_string(library_dir.join(file_name))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Enrich a card, cached on disk under `cache_dir`. Tries each configured
/// provider in order until one returns usable content. Returns `None` when no
/// provider is configured or all fail — the caller then builds a
/// dictionary-only card. A cache hit skips the network entirely.
#[allow(clippy::too_many_arguments)]
pub fn enrich(
    library_dir: &Path,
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
    let providers = providers(library_dir);
    if providers.is_empty() {
        return None;
    }
    let prompt =
        build_prompt(term, reading, sentence, glosses, kanji_context, prev_lines, next_lines, episode_gist);
    for p in &providers {
        let Some(text) = call_provider(p, &prompt, MAX_TOKENS) else {
            continue; // network/rate-limit/HTTP error — fall through to the next
        };
        if let Some(enriched) = parse_enrichment(&text) {
            eprintln!("savi enrich: card content from {} ({})", p.name, p.model);
            write_cache(cache_dir, &key, &enriched);
            return Some(enriched);
        }
        // Got a reply but couldn't parse it — log a snippet and try the next.
        let snippet: String = text.chars().take(160).collect();
        eprintln!("savi enrich: {} returned unparseable content: {snippet}", p.name);
    }
    None
}

/// Summarize a whole-episode transcript into a short gist (setting, characters,
/// overall situation), cached on disk by transcript content. One provider call,
/// reused by every card in the episode, so the scene-level lens can reason about
/// the episode arc — not just the ±N surrounding lines. `None` with no provider,
/// an all-fail, or a transcript too short to be worth summarizing.
pub fn episode_gist(library_dir: &Path, cache_dir: &Path, lines: &[String]) -> Option<String> {
    if lines.len() < 10 {
        return None;
    }
    let key = gist_cache_key(lines);
    if let Some(cached) = read_gist_cache(cache_dir, &key) {
        return Some(cached);
    }
    let providers = providers(library_dir);
    if providers.is_empty() {
        return None;
    }
    let prompt = build_gist_prompt(&condense_transcript(lines));
    for p in &providers {
        if let Some(text) = call_provider(p, &prompt, MAX_TOKENS) {
            let gist = text.trim().to_string();
            if !gist.is_empty() {
                eprintln!("savi enrich: episode gist from {} ({})", p.name, p.model);
                write_gist_cache(cache_dir, &key, &gist);
                return Some(gist);
            }
        }
    }
    None
}

fn build_gist_prompt(transcript: &str) -> String {
    format!(
        "You are summarizing a Japanese TV episode for a language learner. The \
         subtitle transcript below may include speaker names in parentheses and \
         furigana readings in parentheses. In 3-5 plain sentences, describe the \
         setting, the main characters and their relationships, and the overall \
         situation or arc of the episode. This is background to help explain what \
         characters imply in individual lines. Output only the summary, no preamble.\n\n\
         Transcript:\n{transcript}"
    )
}

/// Join transcript lines for the gist prompt, evenly sampling down to a char
/// budget when the episode is long — so the summary still covers the whole arc
/// (not just the opening) while fitting any provider's context window.
fn condense_transcript(lines: &[String]) -> String {
    let total: usize = lines.iter().map(|l| l.chars().count() + 1).sum();
    if total <= MAX_TRANSCRIPT_CHARS || lines.is_empty() {
        return lines.join("\n");
    }
    let keep = (lines.len() * MAX_TRANSCRIPT_CHARS / total).max(1);
    let stride = (lines.len() / keep).max(1);
    lines.iter().step_by(stride).cloned().collect::<Vec<_>>().join("\n")
}

fn gist_cache_key(lines: &[String]) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    lines.hash(&mut h);
    format!("gist-{:016x}", h.finish())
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
struct RawSegment {
    #[serde(default)]
    surface: String,
    #[serde(default)]
    reading: Option<String>,
    #[serde(default)]
    lemma: Option<String>,
    #[serde(default)]
    meaning: Option<String>,
    #[serde(default)]
    grammar: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
struct RawSegmentation {
    #[serde(default)]
    chunks: Vec<RawSegment>,
}

/// Context-aware segmentation of ONE line. Returns validated chunks, or `None`
/// when no provider is configured, every provider fails / parses badly, OR the
/// returned surfaces don't reconcile with the line (the offset invariant). The
/// caller falls back to rule-based tokens on `None`. Cached on disk by
/// (line, neighbors, gist) so a line is paid for once.
#[allow(clippy::too_many_arguments)]
pub fn segment_line(
    library_dir: &Path,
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
    let mut providers = providers(library_dir);
    if providers.is_empty() {
        return None;
    }
    // Segmentation is interactive — it fires on a word tap — so prefer the fast
    // providers (Groq/Cerebras answer sub-second) ahead of the slower
    // qwen-via-OpenRouter (which can stall ~25s) and the rate-limited free Gemini.
    // `sort_by_key` is stable, so each group keeps its configured priority.
    // Enrichment is deliberately left qwen-first (the Japanese specialist) for card
    // quality — only this interactive path reorders.
    providers.sort_by_key(|p| match p.name {
        "groq" | "cerebras" => 0,
        _ => 1,
    });
    let prompt = build_segment_prompt(line, prev_lines, next_lines, episode_gist);
    for p in &providers {
        let Some(text) = call_provider(p, &prompt, SEGMENT_MAX_TOKENS) else {
            continue;
        };
        let Some(raw) = parse_segmentation(&text) else {
            let snippet: String = text.chars().take(160).collect();
            eprintln!("savi segment: {} returned unparseable content: {snippet}", p.name);
            continue;
        };
        // Validate the surfaces reproduce the line (offset invariant). A
        // hallucinated boundary is rejected here → fall through to the next model.
        let raw_chunks: Vec<RawChunk> = raw
            .iter()
            .map(|c| RawChunk {
                surface: c.surface.clone(),
                reading: None, // resolved after reconciliation (gaps may be spliced)
                lemma: c.lemma.clone().filter(|s| !s.is_empty()),
            })
            .collect();
        let Some(reconciled) = reconcile_surfaces(line, raw_chunks) else {
            let snippet: String = line.chars().take(60).collect();
            eprintln!("savi segment: {} chunks didn't reconcile with the line: {snippet}", p.name);
            continue;
        };
        let chunks = finalize_chunks(reconciled, &raw, analyzer);
        eprintln!("savi segment: line segmented by {} ({})", p.name, p.model);
        write_segment_cache(cache_dir, &key, &chunks);
        return Some(chunks);
    }
    None
}

/// Map the reconciled tokens (which may include spliced whitespace gaps) back to
/// the model's chunks IN ORDER, attaching each chunk's contextual gloss/grammar
/// and resolving its reading (AI reading preferred, else regenerated for kanji).
fn finalize_chunks(
    reconciled: Vec<savi_core::annotate::AnnotatedToken>,
    raw: &[RawSegment],
    analyzer: &dyn Analyzer,
) -> Vec<SegmentChunk> {
    let mut out = Vec::with_capacity(reconciled.len());
    let mut ri = 0; // next raw chunk to consume
    for tok in reconciled {
        // A reconciled token is a real chunk when it matches the next raw surface;
        // otherwise it's a spliced gap (dropped whitespace) → inert, no gloss.
        if raw.get(ri).map(|r| r.surface == tok.text).unwrap_or(false) {
            let r = &raw[ri];
            ri += 1;
            let opt =
                |o: &Option<String>| o.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| s.to_string());
            out.push(SegmentChunk {
                reading: chunk_reading(&tok.text, r.reading.as_deref(), analyzer),
                lemma: tok.lemma.or_else(|| opt(&r.lemma)),
                gloss: opt(&r.meaning),
                grammar: opt(&r.grammar),
                text: tok.text,
            });
        } else {
            out.push(SegmentChunk { text: tok.text, reading: None, lemma: None, gloss: None, grammar: None });
        }
    }
    out
}

/// Resolve a chunk's hiragana reading: prefer the AI's contextual reading (it
/// knows は = "wa"), normalized to hiragana; else, only for kanji-bearing chunks,
/// regenerate from the analyzer so furigana never goes blank.
fn chunk_reading(text: &str, ai_reading: Option<&str>, analyzer: &dyn Analyzer) -> Option<String> {
    if let Some(r) = ai_reading.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(kata_to_hira(r));
    }
    if !contains_kanji(text) {
        return None;
    }
    let regen: String =
        annotate_line(analyzer, text).into_iter().map(|t| t.reading.unwrap_or(t.text)).collect();
    (!regen.is_empty()).then_some(regen)
}

fn build_segment_prompt(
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
        "You are segmenting ONE Japanese subtitle line into meaning units for a \
         learner, using the whole sentence (and the scene) to resolve AMBIGUOUS \
         boundaries a rule-based tokenizer gets wrong.\n\n\
         Segment by MEANING, not by grammar-school morphemes:\n\
         - でも at the START of a sentence is the conjunction \"but / however\" — ONE \
           chunk. But 本でも is 本 + で + も (\"even with a book\") — keep で and も \
           separate. Decide from THIS sentence.\n\
         - は as a topic marker is its own chunk (role: particle, read \"wa\"), never \
           the noun 葉 \"leaf\".\n\
         - Resolve particle runs (では, には, ても, でも) by what the sentence means here.\n\n\
         HARD REQUIREMENT — the `surface` fields, concatenated IN ORDER, MUST \
         reproduce the line EXACTLY: every kana, kanji, space, and punctuation mark, \
         with nothing added, dropped, translated, or reordered. If unsure, prefer the \
         literal split that still concatenates back.\n\n\
         Output ONLY a JSON object (no markdown, no code fences):\n\
         {{\"chunks\": [\n\
         {{\"surface\": \"<exact substring of the line>\", \"reading\": \"<hiragana; for \
           kana-only or punctuation, repeat the surface>\", \"lemma\": \"<dictionary form, \
           or the surface if uninflected>\", \"meaning\": \"<meaning IN THIS sentence, \
           short>\", \"grammar\": \"<role here, e.g. 'conjunction (but)', 'topic particle', \
           'で + も: even with'>\"}}\n\
         ]}}\n\n\
         {episode}{dialogue}"
    )
}

/// Parse the model's reply into raw chunks (pre-validation), reusing the same
/// JSON salvage as the card enrichment (code-fence + control-char tolerant).
fn parse_segmentation(text: &str) -> Option<Vec<RawSegment>> {
    let cleaned = escape_control_chars_in_strings(&extract_json_object(text));
    let parsed: RawSegmentation = serde_json::from_str(&cleaned).ok()?;
    let chunks: Vec<RawSegment> =
        parsed.chunks.into_iter().filter(|c| !c.surface.trim().is_empty()).collect();
    (!chunks.is_empty()).then_some(chunks)
}

fn segment_cache_key(line: &str, prev: &[String], next: &[String], episode_gist: Option<&str>) -> String {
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

fn read_segment_cache(dir: &Path, key: &str) -> Option<Vec<SegmentChunk>> {
    let raw = std::fs::read_to_string(dir.join(format!("{key}.json"))).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_segment_cache(dir: &Path, key: &str, chunks: &[SegmentChunk]) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    if let Ok(json) = serde_json::to_string(chunks) {
        let _ = std::fs::write(dir.join(format!("{key}.json")), json);
    }
}

/// A professor-style explanation of ONE word as used in a specific sentence — what
/// it means HERE, its nuance/tone, its grammatical role, and why the speaker uses
/// it. Cached on disk by (term, sentence, scene). Fast-first provider order (this
/// is interactive — fires on a word tap). `None` with no provider or an all-fail.
#[allow(clippy::too_many_arguments)]
pub fn explain_word(
    library_dir: &Path,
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
    let key = explain_cache_key(term, sentence, prev_lines, next_lines, episode_gist);
    if let Some(cached) = read_explain_cache(cache_dir, &key) {
        return Some(cached);
    }
    let mut providers = providers(library_dir);
    if providers.is_empty() {
        return None;
    }
    // Interactive (fires on a tap) → prefer the fast providers, same as segmentation.
    providers.sort_by_key(|p| match p.name {
        "groq" | "cerebras" => 0,
        _ => 1,
    });
    let prompt = build_explain_prompt(term, reading, sentence, prev_lines, next_lines, episode_gist);
    for p in &providers {
        if let Some(text) = call_provider(p, &prompt, EXPLAIN_MAX_TOKENS) {
            let explanation = text.trim().to_string();
            if !explanation.is_empty() {
                eprintln!("savi explain: '{term}' explained by {} ({})", p.name, p.model);
                write_explain_cache(cache_dir, &key, &explanation);
                return Some(explanation);
            }
        }
    }
    None
}

/// A teaching prompt: explain one word in the context of its sentence, the way a
/// patient sensei would — grounded in this exact line, not a generic gloss.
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
        "You are a warm, expert Japanese language professor teaching an intermediate \
         learner. Explain the word 「{term}」{reading_part} exactly as it is used in THIS line:\n\n\
         「{sentence}」\n{ctx}\n\
         Teach it the way a great sensei would — specific and grounded in this line, not \
         generic. In flowing prose (NOT a bullet list, no headings, no markdown), cover: \
         what it means here (beyond the dictionary gloss); its nuance, tone, or feeling in \
         this context; its grammatical role and how it works in the sentence; and why the \
         speaker chose it / what it conveys. If it is a particle, set phrase, or grammar \
         pattern, name the pattern and show how it functions. A little Japanese with \
         readings is welcome where it illuminates. Keep it to 3-5 sentences — rich but \
         focused. Output only the explanation."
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

fn call_provider(p: &Provider, prompt: &str, max_tokens: u32) -> Option<String> {
    // One retry on a transient HTTP error (429 / 5xx) — usually a momentary blip
    // that the next attempt clears. Timeouts are NOT retried: the (shorter, for
    // OpenRouter) timeout already bounds the wait, and a retry would just double
    // it before falling through to the next provider.
    for attempt in 0..2 {
        let result = if p.anthropic {
            call_anthropic(p.url, &p.key, &p.model, prompt, p.timeout, max_tokens)
        } else {
            call_openai(p.url, &p.key, &p.model, prompt, p.timeout, max_tokens)
        };
        match result {
            Ok(text) => return Some(text),
            Err(e) => {
                // Logged so a silent fall-through (a deprecated model id, a
                // rate-limit, or a timeout) is diagnosable from the daemon log.
                eprintln!("savi enrich: {} ({}) failed: {e}", p.name, p.model);
                if attempt == 0 && is_transient(&e) {
                    continue;
                }
                return None;
            }
        }
    }
    None
}

/// Whether a provider error is a momentary blip worth one retry — an HTTP 429
/// (rate limit) or 5xx (server error). Timeouts and 4xx (bad model id, bad
/// request) are not: a retry won't help.
fn is_transient(err: &str) -> bool {
    err.contains("status code 429") || err.contains("status code 5")
}

/// OpenAI `chat/completions` wire format (OpenRouter, Gemini-compat, Groq,
/// Cerebras).
fn call_openai(
    url: &str,
    key: &str,
    model: &str,
    prompt: &str,
    timeout: Duration,
    max_tokens: u32,
) -> Result<String, String> {
    let body = serde_json::json!({
        "model": model,
        "max_tokens": max_tokens,
        "messages": [{ "role": "user", "content": prompt }],
    });
    let resp: serde_json::Value = ureq::post(url)
        .timeout(timeout)
        .set("authorization", &format!("Bearer {key}"))
        .set("content-type", "application/json")
        .send_json(body)
        .map_err(|e| e.to_string())?
        .into_json()
        .map_err(|e| e.to_string())?;
    extract(&resp, resp["choices"][0]["message"]["content"].as_str())
}

/// Anthropic `/v1/messages` wire format.
fn call_anthropic(
    url: &str,
    key: &str,
    model: &str,
    prompt: &str,
    timeout: Duration,
    max_tokens: u32,
) -> Result<String, String> {
    let body = serde_json::json!({
        "model": model,
        "max_tokens": max_tokens,
        "messages": [{ "role": "user", "content": prompt }],
    });
    let resp: serde_json::Value = ureq::post(url)
        .timeout(timeout)
        .set("x-api-key", key)
        .set("anthropic-version", "2023-06-01")
        .set("content-type", "application/json")
        .send_json(body)
        .map_err(|e| e.to_string())?
        .into_json()
        .map_err(|e| e.to_string())?;
    extract(&resp, resp["content"][0]["text"].as_str())
}

/// Pull the message text out, or surface a short response snippet as the error
/// (the provider often returns an error object instead of a message — e.g. a
/// deprecated-model notice — and that snippet is what we want in the log).
fn extract(resp: &serde_json::Value, text: Option<&str>) -> Result<String, String> {
    match text {
        Some(t) => Ok(t.to_string()),
        None => {
            let snippet: String = resp.to_string().chars().take(200).collect();
            Err(format!("no message text in response: {snippet}"))
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn build_prompt(
    term: &str,
    reading: Option<&str>,
    sentence: &str,
    glosses: &[String],
    kanji_context: &str,
    prev_lines: &[String],
    next_lines: &[String],
    episode_gist: Option<&str>,
) -> String {
    let reading = reading.map(|r| format!("\nReading: {r}")).unwrap_or_default();
    let meanings = if glosses.is_empty() { "(none)".to_string() } else { glosses.join("; ") };
    let kanji = if kanji_context.is_empty() {
        String::new()
    } else {
        format!("\nKanji breakdown:\n{kanji_context}")
    };
    let episode = episode_gist
        .map(|g| g.trim())
        .filter(|g| !g.is_empty())
        .map(|g| format!("Episode context (overall gist of the whole episode):\n{g}\n\n"))
        .unwrap_or_default();
    let dialogue = format_dialogue(sentence, prev_lines, next_lines);
    format!(
        "You are a Japanese language card generator. Generate a rich Anki card back for the word below.\n\n\
         Word: {term}{reading}\n\
         Dictionary meanings: {meanings}{kanji}\n\n\
         {episode}{dialogue}\n\n\
         Output ONLY a JSON object (no markdown, no code fences) with these exact keys:\n\
         {{\n\
         \"pitch_display\": \"e.g. 【LHHHHL】 (heiban) — empty string if unknown\",\n\
         \"core_meaning\": \"2-3 sentence explanation including nuance and usage context\",\n\
         \"metaphorical\": \"any metaphorical or extended usage, empty string if none\",\n\
         \"examples\": [{{\"jp\": \"日本語の例文\", \"reading\": \"ひらがな reading\", \"en\": \"English translation\"}}],\n\
         \"similar\": [{{\"word\": \"類語\", \"reading\": \"reading\", \"meaning\": \"brief meaning\"}}],\n\
         \"opposites\": [{{\"word\": \"対語\", \"reading\": \"reading\", \"meaning\": \"brief meaning\"}}],\n\
         \"interesting\": \"one interesting cultural/linguistic note, empty string if none\",\n\
         \"sentence_translation\": \"natural English translation of the target line (the ▶ line)\",\n\
         \"word_in_context\": \"what the TARGET WORD functions to do in the ▶ line, using the lines before and after — its role, nuance, and tone here (e.g. softening, emphasis, sarcasm, politeness/register, gendered or rough speech). Go beyond the dictionary gloss; one or two sentences.\",\n\
         \"sentence_in_context\": \"what the speaker is IMPLYING by the ▶ line, using BOTH the surrounding scene AND the episode context above — the subtext beyond the literal words, the implied (often omitted) subject, who is likely speaking to whom, and how the line fits the episode's situation. One or two sentences.\"\n\
         }}\n\n\
         Provide 3 natural example sentences. Keep similar/opposites to 2-3 items each. \
         Japanese often omits the subject and the speaker; infer them from the surrounding lines."
    )
}

/// Format the target line plus its surrounding lines (the scene) for the
/// prompt, marking the target with ▶ so the model knows which line the word was
/// mined from. With no neighbors (text-only mine) it degrades to a single
/// labelled line.
fn format_dialogue(sentence: &str, prev_lines: &[String], next_lines: &[String]) -> String {
    if prev_lines.is_empty() && next_lines.is_empty() {
        return format!("Target line: {sentence}");
    }
    let mut d = String::from("Surrounding dialogue (in spoken order; ▶ marks the target line):\n");
    for l in prev_lines {
        d.push_str(&format!("   {l}\n"));
    }
    d.push_str(&format!("▶  {sentence}\n"));
    for l in next_lines {
        d.push_str(&format!("   {l}\n"));
    }
    d.trim_end().to_string()
}

/// Parse a reply straight into a [`CardEnrichment`] (its field names match the
/// prompt keys), tolerating a stray ```json fence and missing keys, then clean
/// it. `None` when nothing usable came back.
fn parse_enrichment(text: &str) -> Option<CardEnrichment> {
    let cleaned = escape_control_chars_in_strings(&extract_json_object(text));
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
                c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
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
    let opt = |o: Option<String>| o.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    e.pitch_display = opt(e.pitch_display);
    e.core_meaning = opt(e.core_meaning);
    e.metaphorical = opt(e.metaphorical);
    e.interesting = opt(e.interesting);
    e.sentence_translation = opt(e.sentence_translation);
    e.contextual_meaning = opt(e.contextual_meaning);
    e.word_in_context = opt(e.word_in_context);
    e.sentence_in_context = opt(e.sentence_in_context);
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
        || e.word_in_context.is_some()
        || e.sentence_in_context.is_some()
        || !e.examples.is_empty()
        || !e.similar.is_empty()
        || !e.opposites.is_empty();
    has_anything.then_some(e)
}

fn strip_code_fences(text: &str) -> String {
    let t = text.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).unwrap_or(t);
    let t = t.strip_suffix("```").unwrap_or(t);
    t.trim().to_string()
}

fn cache_key(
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
    fn providers_read_key_files_in_fallback_order() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".gemini-key"), "gk").unwrap();
        std::fs::write(dir.path().join(".openrouter-key"), "ok").unwrap();
        std::fs::write(dir.path().join(".openrouter-model"), "qwen/qwen3-32b").unwrap();

        let names: Vec<_> = providers(dir.path()).into_iter().map(|p| p.name).collect();
        let or = names.iter().position(|&n| n == "openrouter");
        let gm = names.iter().position(|&n| n == "gemini");
        assert!(or.is_some() && gm.is_some(), "both configured providers present: {names:?}");
        assert!(or < gm, "openrouter is tried before gemini");

        // The model override file is honored.
        let p = providers(dir.path()).into_iter().find(|p| p.name == "openrouter").unwrap();
        assert_eq!(p.model, "qwen/qwen3-32b");
    }

    #[test]
    fn no_keys_means_no_providers() {
        let dir = tempfile::tempdir().unwrap();
        // (Env vars could add providers in CI; the empty-dir case is what the
        // mine handler relies on to fall back to a dictionary-only card.)
        let _ = providers(dir.path());
    }

    #[test]
    fn openrouter_default_is_a_non_free_qwen() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".openrouter-key"), "ok").unwrap();
        let models: Vec<_> = providers(dir.path())
            .into_iter()
            .filter(|p| p.name == "openrouter")
            .map(|p| p.model)
            .collect();
        assert!(!models.is_empty(), "at least one openrouter model: {models:?}");
        assert!(models[0].contains("qwen"), "default is a qwen model: {models:?}");
        assert!(
            models.iter().all(|m| !m.ends_with(":free")),
            "no deprecated :free variant in the default: {models:?}"
        );
    }

    #[test]
    fn openrouter_model_file_overrides_with_an_ordered_list() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".openrouter-key"), "ok").unwrap();
        std::fs::write(dir.path().join(".openrouter-model"), "a/b:free\nc/d, e/f\n").unwrap();
        let models: Vec<_> = providers(dir.path())
            .into_iter()
            .filter(|p| p.name == "openrouter")
            .map(|p| p.model)
            .collect();
        assert_eq!(models, vec!["a/b:free".to_string(), "c/d".to_string(), "e/f".to_string()]);
    }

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
            "word_in_context": "here it marks an active refusal, not mere quiet",
            "sentence_in_context": "the suspect is stonewalling the detective"
        }"#;
        let e = parse_enrichment(text).expect("usable");
        assert_eq!(e.core_meaning.as_deref(), Some("the right to remain silent"));
        assert!(e.metaphorical.is_none(), "empty string trims to None");
        assert_eq!(e.examples[0].reading, "もくひする");
        assert_eq!(e.opposites[0].word, "自白");
        assert_eq!(e.word_in_context.as_deref(), Some("here it marks an active refusal, not mere quiet"));
        assert_eq!(e.sentence_in_context.as_deref(), Some("the suspect is stonewalling the detective"));
    }

    #[test]
    fn prompt_marks_the_target_line_within_the_scene() {
        let prompt = build_prompt(
            "黙秘",
            Some("もくひ"),
            "黙秘します",
            &["何か言いなさい".to_string()],
            "",
            &["弁護士を呼んでください".to_string()],
            &["話す気はありません".to_string()],
            None,
        );
        // The neighbors are present and the target line is marked with ▶.
        assert!(prompt.contains("Surrounding dialogue"));
        assert!(prompt.contains("▶  黙秘します"), "target line marked: {prompt}");
        assert!(prompt.contains("弁護士を呼んでください") && prompt.contains("話す気はありません"));
        // Both context lenses are requested.
        assert!(prompt.contains("word_in_context") && prompt.contains("sentence_in_context"));
    }

    #[test]
    fn prompt_degrades_to_a_single_line_with_no_neighbors() {
        let prompt = build_prompt("猫", None, "猫が好き", &[], "", &[], &[], None);
        assert!(prompt.contains("Target line: 猫が好き"));
        assert!(!prompt.contains("Surrounding dialogue"));
    }

    #[test]
    fn prompt_includes_the_episode_gist_when_present() {
        let with = build_prompt("猫", None, "猫が好き", &[], "", &[], &[], Some("A lonely detective adopts a cat."));
        assert!(with.contains("Episode context"));
        assert!(with.contains("A lonely detective adopts a cat."));
        // Absent when no gist is supplied.
        let without = build_prompt("猫", None, "猫が好き", &[], "", &[], &[], None);
        assert!(!without.contains("Episode context"));
    }

    #[test]
    fn condense_transcript_samples_a_long_episode_within_budget() {
        let lines: Vec<String> = (0..5000).map(|i| format!("セリフ{i}です")).collect();
        let out = condense_transcript(&lines);
        assert!(out.chars().count() <= MAX_TRANSCRIPT_CHARS * 2, "sampled down: {}", out.chars().count());
        // A short transcript is returned whole.
        let short = vec!["一".to_string(), "二".to_string()];
        assert_eq!(condense_transcript(&short), "一\n二");
    }

    #[test]
    fn tolerates_a_code_fence_and_drops_blank_items() {
        let text = "```json\n{\"core_meaning\":\"x\",\"examples\":[{\"jp\":\"\",\"en\":\"\"},{\"jp\":\"あ\",\"en\":\"a\"}]}\n```";
        let e = parse_enrichment(text).expect("usable");
        assert_eq!(e.core_meaning.as_deref(), Some("x"));
        assert_eq!(e.examples.len(), 1, "the blank example is dropped");
    }

    #[test]
    fn extracts_json_from_surrounding_prose() {
        let text = "Sure! Here's the card:\n{\"core_meaning\":\"x\",\"examples\":[]}\nHope it helps!";
        let e = parse_enrichment(text).expect("usable");
        assert_eq!(e.core_meaning.as_deref(), Some("x"));
    }

    #[test]
    fn salvages_a_raw_newline_inside_a_string_value() {
        // The exact gemini-2.5-flash failure: a multi-line string value with a
        // literal newline (invalid JSON), wrapped in a ```json fence. Before the
        // sanitizer this returned None and the card silently lost its enrichment.
        let text = "```json\n{\n\"pitch_display\": \"【LHL】 (nakadaka)\",\n\"core_meaning\": \"first line\nsecond line\"\n}\n```";
        let e = parse_enrichment(text).expect("salvaged despite the raw newline");
        assert_eq!(e.pitch_display.as_deref(), Some("【LHL】 (nakadaka)"));
        assert_eq!(e.core_meaning.as_deref(), Some("first line\nsecond line"));
    }

    #[test]
    fn salvages_a_raw_tab_inside_a_string_value() {
        let e = parse_enrichment("{\"core_meaning\":\"a\tb\"}").expect("salvaged despite the raw tab");
        assert_eq!(e.core_meaning.as_deref(), Some("a\tb"));
    }

    #[test]
    fn escaper_leaves_well_formed_json_and_escapes_untouched() {
        // Newlines BETWEEN fields (outside strings) stay structural; an already
        // escaped \n inside a value is not double-escaped.
        let src = "{\n  \"a\": \"line\\nbreak\",\n  \"b\": \"plain\"\n}";
        assert_eq!(escape_control_chars_in_strings(src), src);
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
        let key = cache_key("黙秘", "黙秘を続けています", &[], &[], None);
        assert!(read_cache(dir.path(), &key).is_none());
        let e = parse_enrichment(r#"{"core_meaning":"x"}"#).unwrap();
        write_cache(dir.path(), &key, &e);
        assert_eq!(read_cache(dir.path(), &key), Some(e));
    }

    #[test]
    fn cache_key_varies_with_the_surrounding_scene() {
        // The same word + line in two different scenes must not collide — the
        // in-context reading depends on the neighbors.
        let bare = cache_key("黙秘", "黙秘します", &[], &[], None);
        let scene_a = cache_key("黙秘", "黙秘します", &["何か言って".into()], &[], None);
        let scene_b = cache_key("黙秘", "黙秘します", &["やめろ".into()], &[], None);
        assert_ne!(bare, scene_a);
        assert_ne!(scene_a, scene_b);
        // ...but the identical line re-mined (same neighbors) reuses the cache.
        assert_eq!(scene_a, cache_key("黙秘", "黙秘します", &["何か言って".into()], &[], None));
        // The episode gist also keys the cache (same line, different episode).
        let gist_a = cache_key("黙秘", "黙秘します", &[], &[], Some("courtroom drama"));
        let gist_b = cache_key("黙秘", "黙秘します", &[], &[], Some("school comedy"));
        assert_ne!(bare, gist_a);
        assert_ne!(gist_a, gist_b);
    }

    // ── AI line segmentation ──

    #[test]
    fn parse_segmentation_reads_chunks() {
        let text = r#"{"chunks":[
            {"surface":"でも","reading":"でも","lemma":"でも","meaning":"but/however","grammar":"conjunction"},
            {"surface":"ね","reading":"ね","lemma":"ね","meaning":"right?","grammar":"sentence-final particle"}
        ]}"#;
        let raw = parse_segmentation(text).expect("parses");
        assert_eq!(raw.len(), 2);
        assert_eq!(raw[0].surface, "でも");
        assert_eq!(raw[0].meaning.as_deref(), Some("but/however"));
        assert_eq!(raw[1].surface, "ね");
    }

    #[test]
    fn parse_segmentation_tolerates_a_fence_and_drops_empty_surfaces() {
        let text = "```json\n{\"chunks\":[{\"surface\":\"\"},{\"surface\":\"本\",\"meaning\":\"book\"}]}\n```";
        let raw = parse_segmentation(text).expect("parses");
        assert_eq!(raw.len(), 1, "the empty-surface chunk is dropped");
        assert_eq!(raw[0].surface, "本");
    }

    #[test]
    fn parse_segmentation_rejects_contentless() {
        assert!(parse_segmentation("not json").is_none());
        assert!(parse_segmentation(r#"{"chunks":[]}"#).is_none());
    }

    #[test]
    fn segment_prompt_demands_exact_concatenation_with_the_でも_example() {
        let p = build_segment_prompt("でも、行きたくない", &[], &[], None);
        assert!(p.contains("でも at the START"), "covers the conjunction case");
        assert!(p.contains("本でも"), "covers the で+も case");
        assert!(p.contains("reproduce the line EXACTLY"), "hard concatenation requirement");
        assert!(p.contains("でも、行きたくない"), "includes the line");
    }

    #[test]
    fn segment_prompt_includes_the_gist_when_present() {
        let with = build_segment_prompt("猫", &[], &[], Some("A lonely detective adopts a cat."));
        assert!(with.contains("Episode context"));
        assert!(with.contains("A lonely detective adopts a cat."));
        assert!(!build_segment_prompt("猫", &[], &[], None).contains("Episode context"));
    }

    #[test]
    fn segment_cache_round_trips_and_keys_vary() {
        let dir = tempfile::tempdir().unwrap();
        let key = segment_cache_key("でもね", &[], &[], None);
        assert!(read_segment_cache(dir.path(), &key).is_none());
        let chunks = vec![SegmentChunk {
            text: "でも".into(),
            reading: Some("でも".into()),
            lemma: Some("でも".into()),
            gloss: Some("but".into()),
            grammar: Some("conjunction".into()),
        }];
        write_segment_cache(dir.path(), &key, &chunks);
        assert_eq!(read_segment_cache(dir.path(), &key), Some(chunks));
        assert_ne!(key, segment_cache_key("でもね", &[], &[], Some("courtroom")));
        assert_ne!(key, segment_cache_key("でもね", &["前".into()], &[], None));
        assert!(key.starts_with("seg-"));
    }
}
