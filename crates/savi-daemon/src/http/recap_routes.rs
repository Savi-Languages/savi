use super::*;

const DEFAULT_RECAP_LIMIT: usize = 8;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RecapBody {
    pub(super) limit: Option<usize>,
    repeat: Option<u32>,
}

/// Which words deserve the reel: word-box entries first — graduation
/// candidates ahead of the rest (closest to Known, cheapest win), then by
/// in-episode frequency (the order `synthesize` already emits). An episode
/// whose word box is empty falls back to its `new` entries so the reel is
/// never empty for a fresh learner. Each word rides its FIRST line.
pub(super) fn select_recap_words(
    synthesis: &EpisodeSynthesis,
    report: &BucketReport,
    limit: usize,
) -> Vec<recap::RecapWord> {
    let candidates: HashSet<&str> = report
        .word_box
        .iter()
        .filter(|e| e.graduation_candidate)
        .map(|e| e.lemma.as_str())
        .collect();

    let mut pool: Vec<&SynthesisEntry> = if synthesis.word_box.is_empty() {
        synthesis.new.iter().collect()
    } else {
        synthesis.word_box.iter().collect()
    };
    // Stable sort: lifts graduation candidates without disturbing the
    // occurrences-desc order within each group.
    pool.sort_by_key(|e| !candidates.contains(e.lemma.as_str()));

    pool.into_iter()
        .take(limit)
        .filter_map(|e| {
            let line_index = *e.line_indexes.first()? as usize;
            Some(recap::RecapWord {
                lemma: e.lemma.clone(),
                line_index,
            })
        })
        .collect()
}

/// Build (or rebuild) the episode's recap reel: select words from the word
/// box, plan line ×repeat blocks on the condensed timeline, assemble with
/// ffmpeg off the request thread, write `<id>.recap.m4a` into the library.
pub(super) async fn post_recap(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Path(id): Path<String>,
    Json(body): Json<RecapBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    tokio::task::spawn_blocking(move || {
        with_recording_writer(
            &state.config.library_dir,
            &id,
            owner.as_deref(),
            |_| {
                let sidecar = state.load_sidecar(&id)?;
                let lang = state.episode_lang(&sidecar);
                let analyzer = state.analyzer(&lang)?;
                let limit = body.limit.unwrap_or(DEFAULT_RECAP_LIMIT);
                if limit == 0 {
                    return Err(ApiError::bad_request(
                        "limit must be at least 1",
                    ));
                }
                let repeat = body.repeat.unwrap_or(recap::DEFAULT_REPEAT);

                let lines: Vec<(u32, String)> = sidecar
                    .lines
                    .iter()
                    .map(|l| (l.index as u32, l.text.clone()))
                    .collect();
                // Release the event store before building the reel.
                let words = {
                    let store = state.store.lock().unwrap();
                    let synthesis =
                        synthesize(&*store, analyzer.as_ref(), &id, &lines)?;
                    let report =
                        savi_core::vocab::report(&*store, &lang, |e| {
                            analyzer
                                .reportable_lemmas(&e.surface)
                                .into_iter()
                                .next()
                                .map(|t| t.lemma)
                        })?;
                    select_recap_words(&synthesis, &report, limit)
                };
                if words.is_empty() {
                    return Err(ApiError::bad_request(format!(
            "episode '{id}' has no recap-worthy words (word box and new are \
                 both empty)"
        )));
                }

                let output = recap::recap_for_episode(
                    &state.config.library_dir,
                    &id,
                    &sidecar,
                    &words,
                    repeat,
                )
                .map_err(|e| ApiError::bad_request(format!("recap: {e}")))?;
                Ok(Json(serde_json::json!({
                    "recapPath": output.audio_path,
                    "words": output.words,
                    "durationMs": output
                        .actual_duration_ms
                        .unwrap_or(output.planned_duration_ms),
                })))
            },
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("recap task: {e}")))?
}

/// Serve the recap reel like `get_audio` serves the episode: ServeFile with
/// Range support (iOS Safari scrubbing needs 206s), 404 when absent.
pub(super) async fn get_recap_audio(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    req: Request,
) -> Result<Response, ApiError> {
    if !valid_id(&id) {
        return Err(ApiError::bad_request("invalid episode id"));
    }
    let path = state.read_library_root(&id).join(format!("{id}.recap.m4a"));
    if !path.exists() {
        return Err(ApiError::not_found(format!(
            "recap audio for '{id}' not found"
        )));
    }
    let res = ServeFile::new_with_mime(path, &m4a_mime())
        .oneshot(req)
        .await
        .map_err(|e| ApiError::internal(format!("serve recap audio: {e}")))?;
    Ok(res.into_response())
}

// ── Ingest ───────────────────────────────────────────────────────────────
