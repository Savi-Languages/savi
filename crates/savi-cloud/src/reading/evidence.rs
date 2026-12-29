use super::{
    ApiError, ApiResult, AppState, Arc, AuthUser, Deserialize, Json, Path,
    State, StatusCode,
};

#[derive(Deserialize)]
pub struct PageQuery {
    #[serde(default)]
    pub offset: usize,
    #[serde(default = "page_size")]
    pub count: usize,
}

fn page_size() -> usize {
    24
}

/// Bounded, read-only vocabulary evidence from the SAME Anki + Savi baseline.
pub async fn evidence(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<PageQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    if q.count == 0 || q.count > 50 {
        return Err(ApiError::bad_request("Choose 1–50 sentences"));
    }
    let record = s.store.reading_get(&user, &id).await?.ok_or_else(|| {
        ApiError::new(StatusCode::NOT_FOUND, "Reading not found")
    })?;
    let lang = &record.document.lang;
    let analyzer = s.analyzers.get(lang).ok_or_else(|| {
        ApiError::not_implemented("No analyzer for this language")
    })?;
    let knowledge =
        crate::reading_knowledge::ReadingKnowledge::load(&s, &user, lang)
            .await?;
    let result = tokio::task::spawn_blocking(move || {
        let mut rows = vec![];
        for (i, sentence) in record
            .document
            .sentences
            .iter()
            .enumerate()
            .skip(q.offset)
            .take(q.count)
        {
            let mut tokens = vec![];
            let mut cursor = 0;
            for t in analyzer.analyze(&sentence.text) {
                let Some(offset) = sentence.text[cursor..].find(&t.surface)
                else {
                    continue;
                };
                if offset > 0 {
                    let text = &sentence.text[cursor..cursor + offset];
                    tokens.push(serde_json::json!({ "text": text }));
                }
                cursor += offset + t.surface.len();
                let status =
                    knowledge.status(&t.lemma, &t.surface, t.is_reportable());
                tokens.push(serde_json::json!({
                    "text":t.surface,
                    "lemma":t.lemma,
                    "reading":t.reading,
                    "status":status,
                    "reportable":t.is_reportable()
                }));
            }
            if cursor < sentence.text.len() {
                let text = &sentence.text[cursor..];
                tokens.push(serde_json::json!({ "text": text }));
            }
            rows.push(serde_json::json!({"index":i,"tokens":tokens}));
        }
        serde_json::json!({
            "sentences":rows,
            "baseline":knowledge.baseline,
            "ankiObservedAtMs":knowledge.observed_at_ms
        })
    })
    .await
    .map_err(|_| ApiError::internal("Reading analysis failed"))?;
    Ok(Json(result))
}
