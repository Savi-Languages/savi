use super::*;

pub(super) async fn get_anki_decks(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let url = state.config.anki_url.clone();
    let decks =
        tokio::task::spawn_blocking(move || anki_client::deck_names(&url))
            .await
            .map_err(|e| ApiError::internal(format!("anki task: {e}")))?
            .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;
    Ok(Json(serde_json::json!({ "decks": decks })))
}

#[derive(Deserialize)]
pub(super) struct AnkiKnowledgeQuery {
    pub(super) lang: String,
}

static ANKI_KNOWLEDGE_LOCK: tokio::sync::Mutex<()> =
    tokio::sync::Mutex::const_new(());

pub(super) async fn get_anki_knowledge(
    State(state): State<Arc<AppState>>,
    Query(query): Query<AnkiKnowledgeQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if normalize_lang(&query.lang) != "ja" {
        return Err(ApiError::bad_request(
            "Automatic Anki evidence currently supports Japanese only",
        ));
    }
    let _guard = ANKI_KNOWLEDGE_LOCK.lock().await;
    let analyzer = state.analyzer(&query.lang)?;
    let lang = query.lang;
    let url = state.config.anki_url.clone();
    let snapshot = tokio::task::spawn_blocking(move || {
        let (notes, cards) = anki_client::fetch_collection(&url)?;
        Ok::<_, String>(crate::anki::build_knowledge_snapshot(
            &lang,
            savi_core::event::now_ms(),
            &notes,
            &cards,
            |text| {
                analyzer
                    .reportable_lemmas(text)
                    .into_iter()
                    .map(|token| token.lemma)
                    .collect()
            },
        ))
    })
    .await
    .map_err(|e| ApiError::internal(format!("anki task: {e}")))?
    .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;
    Ok(Json(serde_json::to_value(snapshot).unwrap()))
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct AnkiImportBody {
    pub(super) lang: String,
    pub(super) deck: String,
    word_field: String,
    /// Sentence-aware: seed every content word in the field (for
    /// sentence-mining decks), not just the first.
    #[serde(default)]
    seed_all_words: bool,
}

pub(super) async fn post_anki_import(
    State(state): State<Arc<AppState>>,
    Json(body): Json<AnkiImportBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let analyzer = state.analyzer(&body.lang)?;
    let url = state.config.anki_url.clone();
    let deck = body.deck.clone();
    let (notes, cards) = tokio::task::spawn_blocking(move || {
        anki_client::fetch_deck(&url, &deck)
    })
    .await
    .map_err(|e| ApiError::internal(format!("anki task: {e}")))?
    .map_err(|e| ApiError::upstream(format!("AnkiConnect: {e}")))?;

    let spec = crate::anki::ImportSpec {
        lang: body.lang.clone(),
        deck: body.deck.clone(),
        word_field: body.word_field.clone(),
        seed_all_words: body.seed_all_words,
    };
    let lemmatize = |cleaned: &str| {
        analyzer
            .reportable_lemmas(cleaned)
            .into_iter()
            .map(|t| t.lemma)
            .collect::<Vec<_>>()
    };
    let outcome =
        crate::anki::build_seed_events(&spec, &notes, &cards, lemmatize);

    let store = state.store.lock().unwrap();
    let inserted = crate::anki::apply_seed(&store, &outcome.events)?;
    Ok(Json(
        serde_json::json!({ "report": outcome.report, "inserted": inserted }),
    ))
}

// ── Anki: mine a subtitle line → card ────────────────────────────────────
//
// The reverse of import: turn the word under the cursor into a new Anki note,
// enriched with the line's audio clipped straight from the captured episode.
// The daemon owns the audio + the per-line time map, so it does the whole job
// (clip + AnkiConnect write) — the extension just sends the line + term.
