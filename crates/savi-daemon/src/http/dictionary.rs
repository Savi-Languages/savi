use super::*;

/// JP→EN dictionary lookup for tap-to-define. Only Japanese is embedded
/// (JMdict); other languages return an empty result so the caller falls back
/// gracefully. `term` is a dictionary form (the player passes a token's lemma)
/// or a surface form.
pub(super) async fn get_dict(
    Path((lang, term)): Path<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let base = normalize_lang(&lang);
    let (entries, kanji) = if base == "ja" {
        // Lead with a grammar note for function words (particles/auxiliaries)
        // so the grammatical role outranks any homonym; the real entries
        // follow.
        let mut entries = crate::dict::lookup(&term);
        if let Some(g) = crate::dict::grammar_entry(&term) {
            entries.insert(0, g);
        }
        (entries, crate::kanji::breakdown(&term))
    } else {
        (Vec::new(), Vec::new())
    };
    let metadata = if base == "ja" {
        savi_study::dict::reading_metadata(&term)
    } else {
        serde_json::Value::Null
    };
    Ok(Json(serde_json::json!({ "lang": base,
             "term": term,
             "entries": entries,
             "kanji": kanji,
             "metadata": metadata })))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KanjiFullView {
    #[serde(flatten)]
    info: crate::kanji::KanjiInfo,
    examples: Vec<crate::dict::KanjiExample>,
}

/// Full per-kanji breakdown for one word — KANJIDIC readings/meanings, RTK
/// keyword + components + mnemonic stories, plus example compound words. The
/// example scan is heavier than a hover dict lookup, so this is its own
/// endpoint (the tap panel calls it; the hover popup keeps the lean dict
/// kanji).
pub(super) async fn get_kanji(
    Path((lang, term)): Path<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let base = normalize_lang(&lang);
    if base != "ja" {
        return Ok(Json(
            serde_json::json!({ "lang": base, "term": term, "kanji": [] }),
        ));
    }
    let term_for_task = term.clone();
    let kanji = tokio::task::spawn_blocking(move || {
        crate::kanji::breakdown(&term_for_task)
            .into_iter()
            .map(|info| {
                let examples = info
                    .kanji
                    .chars()
                    .next()
                    .map(|c| crate::dict::words_with_kanji(c, 6))
                    .unwrap_or_default();
                KanjiFullView { info, examples }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| ApiError::internal(format!("kanji task: {e}")))?;
    Ok(Json(
        serde_json::json!({ "lang": base, "term": term, "kanji": kanji }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TokenizeBody {
    pub(super) lang: String,
    pub(super) text: String,
}

/// Tokenize an arbitrary line into ordered tokens (surface + furigana + lemma)
/// — the extension's live-subtitle hover dictionary tokenizes each on-screen
/// subtitle this way, then maps the word under the cursor to its lemma. Tokens
/// concatenate back to the input, so the caller can compute offsets. Requires
/// an analyzer for the language.
pub(super) async fn post_tokenize(
    State(state): State<Arc<AppState>>,
    Json(body): Json<TokenizeBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let lang = normalize_lang(&body.lang);
    let analyzer = state.analyzer(&lang)?;
    let text = body.text;
    let lang_for_task = lang.clone();
    // Merge over-split compounds (e.g. IPADIC's 理事 + 長 → 理事長) so a hover
    // resolves the whole dictionary word, not a bare fragment.
    let (tokens, raw_tokens) = tokio::task::spawn_blocking(move || {
        let raw = annotate_line(analyzer.as_ref(), &text);
        let merged = crate::dict::merge_compounds(&lang_for_task, raw.clone());
        (merged, raw)
    })
    .await
    .map_err(|e| ApiError::internal(format!("tokenize task: {e}")))?;
    Ok(Json(serde_json::json!({ "lang": lang,
             "tokens": tokens,
             "rawTokens": raw_tokens })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SegmentBody {
    pub(super) lang: String,
    pub(super) text: String,
    #[serde(default)]
    pub(super) prev_lines: Vec<String>,
    #[serde(default)]
    pub(super) next_lines: Vec<String>,
    #[serde(default)]
    pub(super) episode_id: Option<String>,
}

/// AI context-aware segmentation of one line (resolves でも-conjunction vs で+も,
/// は-topic vs 葉, …). Returns a SUPERSET of `/v2/tokenize`: `{lang, ai, tokens}`
/// where each token carries the usual {text, reading?, lemma?} plus optional
/// {gloss, grammar} when AI-segmented. `ai:false` falls back to the rule-based
/// tokens, so the endpoint always returns something renderable — no provider /
/// offline / a hallucinated split that won't reconcile → today's behavior.
pub(super) async fn post_segment(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Extension(account): Extension<AccountStatus>,
    Json(body): Json<SegmentBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let lang = normalize_lang(&body.lang);
    // 400 for unsupported langs (matches tokenize)
    let analyzer = state.analyzer(&lang)?;
    let library_dir = state.config.library_dir.clone();
    let cloud_url = state.config.cloud_url.clone();
    // moved into the blocking task; `lang` stays for the response
    let lang_for_task = lang.clone();
    let SegmentBody {
        text,
        prev_lines,
        next_lines,
        episode_id,
        ..
    } = body;

    let (ai, tokens) = tokio::task::spawn_blocking(move || {
        // Relay the caller's JWT to the cloud AI proxy (SV-16). Empty jwt (a
        // LAN-token caller) → the cloud call is skipped, falling back below.
        let cloud = enrichment::Cloud {
            base_url: &cloud_url,
            jwt: &jwt,
        };
        let seg_cache = library_dir.join(".segment");
        let enrich_cache = library_dir.join(".enrichment");
        // Reuse the episode gist (same .enrichment cache as mining) for scene
        // context.
        let gist = episode_id
            .as_deref()
            .and_then(|id| episode_transcript(&library_dir, id))
            .and_then(|lines| {
                enrichment::episode_gist(&cloud, &enrich_cache, &lines)
            });
        match enrichment::segment_line(
            &cloud,
            &seg_cache,
            &lang_for_task,
            &text,
            &prev_lines,
            &next_lines,
            gist.as_deref(),
            analyzer.as_ref(),
        ) {
            Some(chunks) => {
                (true, serde_json::to_value(chunks).unwrap_or_default())
            }
            None => {
                let toks = crate::dict::merge_compounds(
                    &lang_for_task,
                    annotate_line(analyzer.as_ref(), &text),
                );
                (false, serde_json::to_value(toks).unwrap_or_default())
            }
        }
    })
    .await
    .map_err(|e| ApiError::internal(format!("segment task: {e}")))?;

    // Same contract as /v2/explain: `ai:false` names its reason. The rule-based
    // tokens are still returned either way — the fallback is the feature.
    Ok(Json(if ai {
        serde_json::json!({ "lang": lang, "ai": ai, "tokens": tokens })
    } else {
        serde_json::json!({
            "lang": lang, "ai": ai, "tokens": tokens,
            "unavailable": account.unavailable_reason().unwrap_or("provider"),
        })
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExplainBody {
    pub(super) term: String,
    #[serde(default)]
    pub(super) offset_utf16: Option<usize>,
    #[serde(default)]
    pub(super) reading: Option<String>,
    pub(super) text: String,
    #[serde(default)]
    pub(super) prev_lines: Vec<String>,
    #[serde(default)]
    pub(super) next_lines: Vec<String>,
    #[serde(default)]
    pub(super) episode_id: Option<String>,
}

/// A professor-style explanation of ONE word in the context of its sentence —
/// what it means here, its nuance, grammatical role, and why it's used. Returns
/// `{explanation}` (null when no provider is configured or all fail — the panel
/// keeps the dictionary entry it already showed).
pub(super) async fn post_explain(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Extension(account): Extension<AccountStatus>,
    Json(body): Json<ExplainBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let library_dir = state.config.library_dir.clone();
    let cloud_url = state.config.cloud_url.clone();
    let ExplainBody {
        term,
        reading,
        offset_utf16,
        text,
        prev_lines,
        next_lines,
        episode_id,
    } = body;
    let selected =
        enrichment::Selection::new(term, reading, text, offset_utf16)
            .ok_or_else(|| ApiError::bad_request("Invalid word position"))?;

    let explanation = tokio::task::spawn_blocking(move || {
        let cloud = enrichment::Cloud {
            base_url: &cloud_url,
            jwt: &jwt,
        };
        let explain_cache = library_dir.join(".explain");
        let enrich_cache = library_dir.join(".enrichment");
        // Reuse the episode gist (same .enrichment cache as mining) for scene
        // context.
        let gist = episode_id
            .as_deref()
            .and_then(|id| episode_transcript(&library_dir, id))
            .and_then(|lines| {
                enrichment::episode_gist(&cloud, &enrich_cache, &lines)
            });
        enrichment::explain_word(
            &cloud,
            &explain_cache,
            &selected,
            &prev_lines,
            &next_lines,
            gist.as_deref(),
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("explain task: {e}")))?;

    // A null explanation names its reason: the account state when that's what
    // gated it, else "provider" — with a verified identity a provider really
    // was asked and gave nothing. (A cache hit can still answer for a caller
    // with no account; that's a success, not a reason to complain.)
    Ok(Json(match explanation {
        Some(_) => serde_json::json!({ "explanation": explanation }),
        None => serde_json::json!({
            "explanation": null,
            "unavailable": account.unavailable_reason().unwrap_or("provider"),
        }),
    }))
}

// ── Synthesis ────────────────────────────────────────────────────────────
