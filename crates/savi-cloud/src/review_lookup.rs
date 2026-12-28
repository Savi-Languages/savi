use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    routes::base_lang,
    AppState,
};
use axum::{
    extract::{Path, State},
    Json,
};
use savi_study::{annotate, dict, kanji};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Deserialize)]
pub struct Sentence {
    lang: String,
    text: String,
}

pub async fn tokenize(
    State(state): State<Arc<AppState>>,
    AuthUser(_): AuthUser,
    Json(body): Json<Sentence>,
) -> ApiResult<Json<Value>> {
    if body.text.len() > 16_000 || body.lang.len() > 32 {
        return Err(ApiError::bad_request(
            "Sentence or language tag is too long",
        ));
    }
    let lang = base_lang(&body.lang);
    if lang.len() != 2 || !lang.bytes().all(|c| c.is_ascii_lowercase()) {
        return Err(ApiError::bad_request("Unsupported language"));
    }
    tokio::task::spawn_blocking(move || {
        let analyzer = state
            .analyzers
            .get(&lang)
            .ok_or_else(|| ApiError::bad_request("Unsupported language"))?;
        let raw = annotate::annotate_line(analyzer.as_ref(), &body.text);
        let tokens = dict::merge_compounds(&lang, raw.clone());
        Ok(Json(json!({"lang":lang,"tokens":tokens,"rawTokens":raw})))
    })
    .await
    .map_err(|_| ApiError::internal("Tokenization failed"))?
}

pub async fn dictionary(
    AuthUser(_): AuthUser,
    Path((lang, term)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    if term.trim().is_empty() || term.len() > 500 || lang.len() > 32 {
        return Err(ApiError::bad_request("Invalid dictionary query"));
    }
    let lang = base_lang(&lang);
    tokio::task::spawn_blocking(move || {
        let mut entries = Vec::new();
        let mut characters = Vec::new();
        if lang == "ja" {
            entries.extend(dict::grammar_entry(&term));
            entries.extend(dict::lookup(&term));
            characters.extend(kanji::breakdown(&term).into_iter().map(|k| {
                json!({
                    "kanji":k.kanji, "keyword":k.keyword, "meanings":k.meanings,
                    "on":k.on, "kun":k.kun, "components":k.components,
                    "communityStory":k.community_story
                })
            }));
        }
        let mut result = json!({
            "lang":lang, "term":term, "entries":entries, "kanji":characters
        });
        if lang == "ja" {
            result["metadata"] = dict::reading_metadata(&term);
        }
        Json(result)
    })
    .await
    .map_err(|_| ApiError::internal("Dictionary lookup failed"))
}
