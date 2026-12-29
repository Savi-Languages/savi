use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AnkiMineBody {
    /// Platform-stable episode id (same value the capture used), so the daemon
    /// can find the episode's audio + per-line windows.
    pub(super) episode_id: String,
    /// The subtitle line as shown on screen — used to locate the captured line
    /// (and its audio window), and the card front when no capture exists yet.
    pub(super) line_text: String,
    /// The inflected surface (the token under the cursor) to bold in the
    /// sentence. Optional — falls back to `term`.
    #[serde(default)]
    pub(super) surface: Option<String>,
    /// Headword to define: the dictionary form when the analyzer supplied one,
    /// else the surface.
    pub(super) term: String,
    #[serde(default)]
    pub(super) reading: Option<String>,
    /// JPEG screenshot of the current video frame (base64, no `data:` prefix),
    /// captured by the extension and stored as Anki media. Optional.
    #[serde(default)]
    pub(super) image_base64: Option<String>,
    /// Target deck; defaults to "savi".
    #[serde(default)]
    pub(super) deck: Option<String>,
}

pub(super) async fn post_anki_mine(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Json(body): Json<AnkiMineBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let anki_url = state.config.anki_url.clone();
    let library_dir = state.config.library_dir.clone();
    let cloud_url = state.config.cloud_url.clone();
    let deck = body.deck.clone().unwrap_or_else(|| "savi".to_string());
    // The captured episode (audio + per-line windows) may not exist yet — a
    // user can mine a definition before ever recording. Missing → text-only
    // card. The extension sends the platform id (`netflix:<videoId>`), but the
    // stitched deliverable lives under `<show>/<ep>` — translate via the
    // capture's episode.json so mining finds the audio + per-line timings.
    let resolved_id = resolve_library_id(&library_dir, &body.episode_id);
    let sidecar = state.load_sidecar(&resolved_id).ok();
    let audio_path = state.read_audio_path(&resolved_id);
    // The JP analyzer drives the furigana reading line — best-effort.
    let analyzer = state.analyzer("ja").ok();

    let outcome = tokio::task::spawn_blocking(move || {
        let cloud = enrichment::Cloud {
            base_url: &cloud_url,
            jwt: &jwt,
        };
        mine_line_blocking(MineArgs {
            anki_url: &anki_url,
            library_dir: &library_dir,
            cloud: &cloud,
            audio_path: &audio_path,
            episode_id: &body.episode_id,
            sidecar: sidecar.as_ref(),
            analyzer: analyzer.as_deref(),
            line_text: &body.line_text,
            surface: body.surface.as_deref(),
            term: &body.term,
            reading: body.reading.as_deref(),
            image_base64: body.image_base64.as_deref(),
            deck: &deck,
        })
    })
    .await
    .map_err(|e| ApiError::internal(format!("mine task: {e}")))?
    .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;

    Ok(Json(serde_json::json!({
        "ok": true,
        "noteId": outcome.note_id,
        "hadAudio": outcome.had_audio,
        "hadImage": outcome.had_image,
        "enriched": outcome.enriched,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReviewCardBody {
    #[serde(default)]
    enrich: bool,
    #[serde(default)]
    prompt_only: bool,
    #[serde(default)]
    default_prompt: bool,
    prompt: Option<String>,
    instructions: Option<String>,
    pub(super) episode_id: String,
    pub(super) line_text: String,
    pub(super) term: String,
    #[serde(default)]
    context: Vec<String>,
}

pub(super) async fn post_review_card(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Json(body): Json<ReviewCardBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !valid_id(&body.episode_id)
        || body.term.trim().is_empty()
        || body.term.len() > 500
        || body.line_text.len() > 12000
        || body.context.len() > 20
        || body.context.iter().any(|line| line.len() > 4000)
    {
        return Err(ApiError::bad_request("Review card is too large"));
    }
    if body.prompt.is_some() {
        return Err(ApiError::bad_request(
            "The full prompt is read-only. Edit teaching preferences instead.",
        ));
    }
    if let Some(instructions) = &body.instructions {
        review_prompt::validate(instructions).map_err(ApiError::bad_request)?;
        if body.enrich && jwt.is_empty() {
            return Err(ApiError::bad_request("Sign in to regenerate"));
        }
    }
    type Prepared = Result<serde_json::Value, String>;
    let result = tokio::task::spawn_blocking(move || -> Prepared {
        let saved_path = review_prompt::path(
            &state.config.library_dir,
            &jwt,
            &body.episode_id,
            &body.term,
            &body.line_text,
        );
        if body.instructions.is_none() && !body.default_prompt {
            let saved = saved_path.as_deref().and_then(review_prompt::load);
            if let Some(saved) = saved {
                return Ok(saved);
            }
        }
        // An exact existing card keeps the learner's own explanations and
        // captured media.
        if !body.prompt_only && body.instructions.is_none() {
            if let Some(saved) = anki_client::saved_review_card(
                &state.config.anki_url,
                &body.line_text,
                &body.term,
                &body.episode_id,
            ) {
                return Ok(saved);
            }
        }
        let roots = library_sources::roots(&state.config.library_dir);
        let source = roots.into_iter().find_map(|root| {
            let id = resolve_library_id(&root, &body.episode_id);
            // `valid_id` FIRST, and not as one `&&` operand among three: it is
            // the path-traversal guard, and `id` comes from the request body.
            // Binding the two `is_file()` probes to locals first (which is
            // what I did while wrapping this line) made them run on a path
            // built from an unvalidated id — an existence oracle for anything
            // on disk, gated only afterwards.
            if !valid_id(&id) {
                return None;
            }
            let has_sidecar = root.join(format!("{id}.sidecar.json")).is_file();
            let has_audio = root.join(format!("{id}.m4a")).is_file();
            (has_sidecar && has_audio).then_some((root, id))
        });
        let sidecar = source
            .as_ref()
            .and_then(|(root, id)| {
                std::fs::read(root.join(format!("{id}.sidecar.json"))).ok()
            })
            .and_then(|raw| serde_json::from_slice::<Sidecar>(&raw).ok());
        let wanted = normalize_ws(&body.line_text);
        let matched = sidecar.as_ref().and_then(|s| {
            s.lines.iter().position(|l| normalize_ws(&l.text) == wanted)
        });
        let (prev, next) = match (sidecar.as_ref(), matched) {
            (Some(s), Some(i)) => (
                s.lines[i.saturating_sub(6)..i]
                    .iter()
                    .map(|l| l.text.clone())
                    .collect(),
                s.lines[i + 1..(i + 7).min(s.lines.len())]
                    .iter()
                    .map(|l| l.text.clone())
                    .collect(),
            ),
            _ => (body.context.clone(), Vec::new()),
        };
        let want_ai = body.enrich && body.instructions.is_none();
        let cloud = enrichment::Cloud {
            base_url: &state.config.cloud_url,
            jwt: if want_ai { &jwt } else { "" },
        };
        let analyzer = state.analyzer("ja").ok();
        let audio_path = source
            .as_ref()
            .map(|(root, id)| root.join(format!("{id}.m4a")))
            .unwrap_or_default();
        let args = MineArgs {
            anki_url: &state.config.anki_url,
            library_dir: &state.config.library_dir,
            cloud: &cloud,
            audio_path: &audio_path,
            episode_id: &body.episode_id,
            sidecar: sidecar.as_ref(),
            analyzer: analyzer.as_deref(),
            line_text: &body.line_text,
            surface: Some(&body.term),
            term: &body.term,
            reading: None,
            image_base64: None,
            deck: "savi",
        };
        let mut prepared = prepare_card(&args, &body.line_text, &prev, &next);
        let prompt_status = if let Some(instructions) = &body.instructions {
            prepared.ai_prompt =
                review_prompt::compose(&prepared.ai_prompt, instructions);
            if body.enrich {
                let cloud = enrichment::Cloud {
                    base_url: &state.config.cloud_url,
                    jwt: &jwt,
                };
                let fresh = enrichment::regenerate(&cloud, &prepared.ai_prompt)
                    .ok_or(
                        "AI could not generate valid details. Your previous \
                         explanation is unchanged.",
                    )?;
                prepared.ai_enrichment = Some(fresh);
                "sent"
            } else {
                "prepared"
            }
        } else {
            "prepared"
        };
        let reading = prepared
            .entries
            .first()
            .and_then(|e| e.readings.first())
            .map(String::as_str);
        let card = crate::card::build_card(&crate::card::CardInput {
            term: &body.term,
            surface: Some(&body.term),
            reading,
            sentence: &body.line_text,
            entries: &prepared.entries,
            kanji: &prepared.kanji,
            furigana: &prepared.furigana,
            enrichment: prepared.ai_enrichment.as_ref(),
            image_filename: None,
            audio_filename: None,
        });
        let result = serde_json::json!({"html":card.back,
             "source":"savi",
             "enriched":prepared.ai_enrichment.is_some(),
             "media":{},
            "prompt":prepared.ai_prompt,
                 "promptStatus":prompt_status,
             "instructions":body.instructions.as_deref().unwrap_or("")});
        if body.instructions.is_some() && body.enrich {
            let path =
                saved_path.ok_or("Could not identify the signed-in owner")?;
            review_prompt::save(&path, &result).map_err(|_| {
                "Could not save \
                 regenerated details"
            })?;
        }
        Ok(result)
    })
    .await
    .map_err(|e| ApiError::internal(format!("Review card: {e}")))?
    .map_err(ApiError::internal)?;
    Ok(Json(result))
}
