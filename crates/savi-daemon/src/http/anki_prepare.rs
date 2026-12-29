use super::*;

pub(super) struct MineArgs<'a> {
    pub(super) anki_url: &'a str,
    pub(super) library_dir: &'a std::path::Path,
    /// The cloud AI proxy handle (base URL + relayed JWT) for card enrichment.
    pub(super) cloud: &'a enrichment::Cloud<'a>,
    pub(super) audio_path: &'a std::path::Path,
    pub(super) episode_id: &'a str,
    pub(super) sidecar: Option<&'a Sidecar>,
    pub(super) analyzer: Option<&'a dyn Analyzer>,
    pub(super) line_text: &'a str,
    pub(super) surface: Option<&'a str>,
    pub(super) term: &'a str,
    pub(super) reading: Option<&'a str>,
    pub(super) image_base64: Option<&'a str>,
    pub(super) deck: &'a str,
}

pub(super) struct MineOutcome {
    pub(super) note_id: i64,
    pub(super) had_audio: bool,
    pub(super) had_image: bool,
    /// Whether AI enrichment was attached. `false` = the card fell back to the
    /// dictionary-only body (no provider, or every provider failed) — surfaced
    /// to the extension so the toast can say so instead of silently degrading.
    pub(super) enriched: bool,
}

pub(super) struct PreparedCard {
    pub(super) entries: Vec<crate::card::CardEntry>,
    pub(super) kanji: Vec<crate::card::CardKanji>,
    pub(super) furigana: Vec<crate::card::CardFuriganaToken>,
    pub(super) ai_enrichment: Option<crate::card::CardEnrichment>,
    pub(super) ai_prompt: String,
}

// Shared by Anki mining and Savi review; preparing content never writes an Anki
// note.
pub(super) fn prepare_card(
    args: &MineArgs,
    sentence: &str,
    prev_lines: &[String],
    next_lines: &[String],
) -> PreparedCard {
    // 2. Dictionary glosses for the headword (offline JMdict).
    let entries: Vec<crate::card::CardEntry> = crate::dict::lookup(args.term)
        .into_iter()
        .map(|e| crate::card::CardEntry {
            kanji: e.kanji,
            readings: e.readings,
            senses: e
                .senses
                .into_iter()
                .map(|s| crate::card::CardSense {
                    pos: s.pos,
                    glosses: s.glosses,
                })
                .collect(),
        })
        .collect();

    // 3. Kanji breakdown (offline KANJIDIC readings/meanings + RTK keyword /
    //    components / mnemonic, plus example words from JMdict).
    let kanji: Vec<crate::card::CardKanji> = crate::kanji::breakdown(args.term)
        .into_iter()
        .map(|k| {
            let ch = k.kanji.chars().next().unwrap_or(' ');
            let examples = crate::dict::words_with_kanji(ch, 6)
                .into_iter()
                // don't list the mined word itself
                .filter(|e| e.word != args.term)
                .take(3)
                .map(|e| crate::card::CardKanjiExample {
                    word: e.word,
                    reading: e.reading,
                })
                .collect();
            crate::card::CardKanji {
                ch,
                keyword: k.keyword,
                on: k.on,
                kun: k.kun,
                meanings: k.meanings,
                components: k.components,
                story: k.story,
                community_story: k.community_story,
                examples,
            }
        })
        .collect();

    // 3b. Concise kanji context for the AI prompt (offline RTK).
    let kanji_context: String = kanji
        .iter()
        .map(|k| {
            if k.components.is_empty() {
                format!("{}: {}", k.ch, k.keyword)
            } else {
                format!(
                    "{}: {} (components: {})",
                    k.ch,
                    k.keyword,
                    k.components.join(", ")
                )
            }
        })
        .collect::<Vec<_>>()
        .join("\n");

    // 3c. Optional AI enrichment (Lesson 2) — tries the configured provider
    //     chain (OpenRouter → Gemini → Groq → Cerebras → Anthropic). A pure
    //     enhancement, cached on disk by (term, sentence); no provider or an
    //     all-fail just leaves the card dictionary-only.
    let ai_prompt;
    let ai_enrichment = {
        let glosses: Vec<String> = entries
            .iter()
            .flat_map(|e| e.senses.iter())
            .flat_map(|s| s.glosses.iter().cloned())
            .take(8)
            .collect();
        let cache_dir = args.library_dir.join(".enrichment");
        // Whole-episode gist for the scene-level lens — read the FULL
        // transcript the capture stored (every line, not just the watched
        // ones), summarized once and cached per episode. None for a
        // never-captured episode.
        let episode_gist = library_sources::roots(args.library_dir)
            .iter()
            .find_map(|root| episode_transcript(root, args.episode_id))
            .and_then(|lines| {
                enrichment::episode_gist(args.cloud, &cache_dir, &lines)
            });
        ai_prompt = enrichment::build_prompt(
            args.term,
            args.reading,
            sentence,
            &glosses,
            &kanji_context,
            prev_lines,
            next_lines,
            episode_gist.as_deref(),
        );
        enrichment::enrich(
            args.cloud,
            &cache_dir,
            args.term,
            args.reading,
            sentence,
            &glosses,
            &kanji_context,
            &prev_lines,
            &next_lines,
            episode_gist.as_deref(),
        )
    };

    // 3d. Furigana reading line for the sentence (best-effort; needs analyzer).
    let furigana: Vec<crate::card::CardFuriganaToken> = match args.analyzer {
        Some(an) => annotate_line(an, sentence)
            .into_iter()
            .map(|t| {
                let is_target = args.surface == Some(t.text.as_str());
                crate::card::CardFuriganaToken {
                    text: t.text,
                    reading: t.reading,
                    is_target,
                }
            })
            .collect(),
        None => Vec::new(),
    };

    PreparedCard {
        entries,
        kanji,
        furigana,
        ai_enrichment,
        ai_prompt,
    }
}

/// Synchronous mine pipeline (run under `spawn_blocking`): resolve the
/// captured line + its audio window, look up the dictionary, clip the line's
/// audio (best-effort), build the card, and create the Anki note. Audio is a
/// bonus: a missing capture or an ffmpeg failure yields a text-only card, not
/// a failed mine.
pub(super) fn mine_line_blocking(
    args: MineArgs,
) -> Result<MineOutcome, String> {
    // 1. Resolve the canonical sentence + audio window. Prefer the captured
    //    line (its text is exactly what was timed); fall back to on-screen
    //    text. Keep the matched line's POSITION in the sidecar so we can pull
    //    the surrounding lines (the scene) for the AI's in-context sections.
    let matched_pos = args.sidecar.and_then(|s| {
        let want = normalize_ws(args.line_text);
        s.lines.iter().position(|l| normalize_ws(&l.text) == want)
    });
    let matched = match (args.sidecar, matched_pos) {
        (Some(s), Some(i)) => Some(&s.lines[i]),
        _ => None,
    };
    let sentence = matched.map(|l| l.text.as_str()).unwrap_or(args.line_text);

    // 1b. Surrounding dialogue window (the scene): a few lines before/after the
    //     target in spoken order, feeding the word-in-context and scene-subtext
    //     sections. Empty when the line isn't in a captured sidecar (text-only
    //     mine) — enrichment then works from the single line alone.
    const SCENE_WINDOW: usize = 6;
    let (prev_lines, next_lines): (Vec<String>, Vec<String>) =
        match (args.sidecar, matched_pos) {
            (Some(s), Some(i)) => {
                let lo = i.saturating_sub(SCENE_WINDOW);
                let hi = (i + 1 + SCENE_WINDOW).min(s.lines.len());
                (
                    s.lines[lo..i].iter().map(|l| l.text.clone()).collect(),
                    s.lines[i + 1..hi].iter().map(|l| l.text.clone()).collect(),
                )
            }
            _ => (Vec::new(), Vec::new()),
        };

    let PreparedCard {
        entries,
        kanji,
        furigana,
        ai_enrichment,
        ..
    } = prepare_card(&args, sentence, &prev_lines, &next_lines);

    // A filesystem-safe stem shared by the line's audio + screenshot media.
    let stem = match matched {
        Some(l) => {
            format!("savi_{}_{}", sanitize_filename(args.episode_id), l.index)
        }
        None => format!(
            "savi_{}_{}",
            sanitize_filename(args.episode_id),
            short_hash(sentence)
        ),
    };

    // 4. Clip the line's audio out of the condensed episode (best-effort).
    let mut stored_audio: Option<String> = None;
    if let Some(line) = matched.filter(|l| l.end_ms > l.start_ms) {
        if args.audio_path.exists() {
            let mine_dir = args.library_dir.join(".savi-mine");
            if std::fs::create_dir_all(&mine_dir).is_ok() {
                let filename = format!("{stem}.m4a");
                let out = mine_dir.join(&filename);
                let plan = [recap::ReelSegment::Clip {
                    start_ms: line.start_ms,
                    end_ms: line.end_ms,
                }];
                match recap::build_reel(args.audio_path, &plan, &out) {
                    Ok(()) => {
                        if let Some(path) = out.to_str() {
                            anki_client::store_media_file(
                                args.anki_url,
                                &filename,
                                path,
                            )?;
                            stored_audio = Some(filename);
                        }
                        let _ = std::fs::remove_file(&out);
                    }
                    Err(e) => eprintln!(
                        "savi mine: clip failed for '{}': {e}",
                        args.episode_id
                    ),
                }
            }
        }
    }

    // 4a. Mined mid-recording? The finished deliverable doesn't have this line
    //     yet — clip its audio straight from the LIVE capture buffer (the
    //     in-progress .webm segments) so cards made *while watching* get audio.
    //     A no-op (logged) when there's no active capture for this episode.
    if stored_audio.is_none() {
        let mine_dir = args.library_dir.join(".savi-mine");
        if std::fs::create_dir_all(&mine_dir).is_ok() {
            let filename = format!("{stem}.m4a");
            let out = mine_dir.join(&filename);
            let capture_id = capture::safe(args.episode_id);
            match capture::clip_line_from_live_capture(
                args.library_dir,
                &capture_id,
                args.line_text,
                &out,
            ) {
                Ok(()) => {
                    if let Some(path) = out.to_str() {
                        if anki_client::store_media_file(
                            args.anki_url,
                            &filename,
                            path,
                        )
                        .is_ok()
                        {
                            stored_audio = Some(filename);
                        }
                    }
                    let _ = std::fs::remove_file(&out);
                }
                Err(e) => {
                    eprintln!(
                        "savi mine: live-buffer clip skipped for '{}': {e}",
                        args.episode_id
                    )
                }
            }
        }
    }

    // 4b. Store the screenshot (base64 straight to AnkiConnect — no decode).
    let mut stored_image: Option<String> = None;
    if let Some(b64) = args.image_base64.filter(|s| !s.is_empty()) {
        let filename = format!("{stem}.jpg");
        match anki_client::store_media_file_data(args.anki_url, &filename, b64)
        {
            Ok(_) => stored_image = Some(filename),
            Err(e) => eprintln!(
                "savi mine: image store failed for '{}': {e}",
                args.episode_id
            ),
        }
    }

    // 5. Build the card from whatever we resolved.
    let card = crate::card::build_card(&crate::card::CardInput {
        term: args.term,
        surface: args.surface,
        reading: args.reading,
        sentence,
        entries: &entries,
        kanji: &kanji,
        furigana: &furigana,
        enrichment: ai_enrichment.as_ref(),
        image_filename: stored_image.as_deref(),
        audio_filename: stored_audio.as_deref(),
    });

    // 6. Ensure deck + model, then add the note.
    anki_client::create_deck(args.anki_url, args.deck)?;
    anki_client::ensure_savi_model(args.anki_url)?;
    let note_id = anki_client::add_note(
        args.anki_url,
        args.deck,
        &card.front,
        &card.back,
        &card.tags,
        false,
    )?;

    Ok(MineOutcome {
        note_id,
        had_audio: stored_audio.is_some(),
        had_image: stored_image.is_some(),
        enriched: ai_enrichment.is_some(),
    })
}

/// Strip all whitespace for matching an on-screen subtitle line to a captured
/// one (Japanese text has no inter-word spaces; the DOM may add newlines or
/// trailing whitespace the captured SRT doesn't).
pub(super) fn normalize_ws(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

/// Filesystem-safe stem for a media filename — ASCII alphanumerics kept,
/// everything else (episode ids carry `:`) replaced with `_`.
fn sanitize_filename(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}
