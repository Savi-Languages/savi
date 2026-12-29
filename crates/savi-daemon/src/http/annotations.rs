use super::*;

pub(super) async fn get_synthesis(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<EpisodeSynthesis>, ApiError> {
    let sidecar = state.load_sidecar(&id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let lines: Vec<(u32, String)> = sidecar
        .lines
        .iter()
        .map(|l| (l.index as u32, l.text.clone()))
        .collect();
    let store = state.store.lock().unwrap();
    let report = synthesize(&*store, analyzer.as_ref(), &id, &lines)?;
    Ok(Json(report))
}

// ── Annotated lines (furigana + word-status coloring) ────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnnotatedTokenView {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    parts: Vec<AnnotatedToken>,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lemma: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bucket: Option<Bucket>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnnotatedLine {
    index: usize,
    tokens: Vec<AnnotatedTokenView>,
}

/// Tokenized lines with per-token furigana readings + learning bucket — what
/// the player's furigana overlay and word-status coloring read. Requires an
/// analyzer for the episode's language (400 otherwise; the player falls back
/// to plain text). Tokenization runs off the request thread, then a single
/// store-lock resolves every token's bucket.
pub(super) async fn get_annotated(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let sidecar = state.load_sidecar(&id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let lines: Vec<(usize, String)> = sidecar
        .lines
        .iter()
        .map(|l| (l.index, l.text.clone()))
        .collect();
    let state2 = state.clone();
    let lang2 = lang.clone();

    let annotated = tokio::task::spawn_blocking(move || {
        // Tokenize all lines first (no store lock during lindera work), then
        // take the lock once for every bucket lookup.
        let tokenized: Vec<(
            usize,
            Vec<(AnnotatedToken, Vec<AnnotatedToken>)>,
        )> = lines
            .into_iter()
            .map(|(idx, text)| {
                let raw = annotate_line(analyzer.as_ref(), &text);
                let merged = crate::dict::merge_compounds(&lang2, raw.clone());
                let mut raw = raw.into_iter().peekable();
                let tokens = merged
                    .into_iter()
                    .map(|token| {
                        let mut parts = Vec::new();
                        let mut bytes = 0;
                        while bytes < token.text.len() {
                            let Some(part) = raw.next() else {
                                break;
                            };
                            bytes += part.text.len();
                            parts.push(part);
                        }
                        if parts.len() <= 1 {
                            parts.clear();
                        }
                        (token, parts)
                    })
                    .collect();
                (idx, tokens)
            })
            .collect();
        let store = state2.store.lock().unwrap();
        // One Level-2 pass resolves every lemma's bucket up front; the
        // per-token lookups below are then a plain HashMap read.
        let prior = savi_core::vocab::buckets(&*store, &lang2, |e| {
            analyzer
                .reportable_lemmas(&e.surface)
                .into_iter()
                .next()
                .map(|t| t.lemma)
        })
        .unwrap_or_default();
        drop(store);
        tokenized
            .into_iter()
            .map(|(index, toks)| {
                let tokens = toks
                    .into_iter()
                    .map(|(t, parts)| {
                        let bucket = t
                            .lemma
                            .as_ref()
                            .and_then(|l| prior.get(l).copied());
                        AnnotatedTokenView {
                            parts,
                            text: t.text,
                            reading: t.reading,
                            lemma: t.lemma,
                            bucket,
                        }
                    })
                    .collect();
                AnnotatedLine { index, tokens }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| ApiError::internal(format!("annotate task: {e}")))?;

    Ok(Json(
        serde_json::json!({ "lang": lang, "lines": annotated }),
    ))
}

// ── Recap reel ───────────────────────────────────────────────────────────
