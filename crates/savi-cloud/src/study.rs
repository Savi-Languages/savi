//! Read-only episode analysis for a signed-in learner.
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    reading_knowledge::ReadingKnowledge,
    AppState,
};
use axum::{extract::State, Json};
use savi_core::{analyzer::Analyzer, vocab::Bucket};
use savi_study::{annotate, dict};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeBody {
    episode_id: String,
    lang: String,
    lines: Vec<EpisodeLine>,
}
#[derive(Deserialize)]
pub struct EpisodeLine {
    index: u32,
    text: String,
}

/// Read-only analysis of a synced transcript. Never records exposure or calls
/// AI.
pub async fn episode(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(mut b): Json<EpisodeBody>,
) -> ApiResult<Json<Value>> {
    let mut indexes = std::collections::HashSet::new();
    if b.episode_id.trim().is_empty()
        || b.lang.len() > 32
        || b.episode_id.len() > 1000
        || b.lines.len() > 10000
        || b.lines.iter().map(|l| l.text.len()).sum::<usize>() > 500_000
        || b.lines
            .iter()
            .any(|l| l.text.len() > 16000 || !indexes.insert(l.index))
    {
        return Err(ApiError::bad_request(
            "Transcript is too large or has duplicate line indexes",
        ));
    }
    b.lang = crate::routes::base_lang(&b.lang);
    let analyzer = s
        .analyzers
        .get(&b.lang)
        .ok_or_else(|| ApiError::bad_request("Unsupported language"))?;
    // A cutover invalidates older imports before selecting the projection.
    let evidence = ReadingKnowledge::evidence(&s, &user, &b.lang).await;
    let projection = crate::routes::projections(&s, &user, &b.lang).await?;
    let prior = savi_core::vocab::buckets_from_aggs(&projection.aggs);
    let knowledge = match evidence {
        Ok(imports) => {
            let now = savi_core::event::now_ms();
            let current = imports.current_at(&b.lang, now);
            ReadingKnowledge::from_evidence(projection, &imports, current)
        }
        Err(_) => {
            crate::savi_warn!("study_episode optional_evidence_unavailable");
            ReadingKnowledge::without_imports(projection)
        }
    };
    let result = tokio::task::spawn_blocking(move || {
        let lines = b
            .lines
            .iter()
            .map(|line| {
                annotate_line(
                    line,
                    &b.lang,
                    analyzer.as_ref(),
                    &prior,
                    &knowledge,
                )
            })
            .collect::<Vec<_>>();
        let input = b
            .lines
            .into_iter()
            .map(|l| (l.index, l.text))
            .collect::<Vec<_>>();
        let synthesis = savi_study::synthesis::synthesize_from_buckets(
            &prior,
            analyzer.as_ref(),
            &b.episode_id,
            &input,
        );
        json!({
            "annotated": {"lang": b.lang, "lines": lines},
            "synthesis": synthesis
        })
    })
    .await
    .map_err(|_| ApiError::internal("Episode analysis failed"))?;
    Ok(Json(result))
}

fn annotate_line(
    line: &EpisodeLine,
    lang: &str,
    analyzer: &dyn Analyzer,
    prior: &HashMap<String, Bucket>,
    knowledge: &ReadingKnowledge,
) -> Value {
    let raw = annotate::annotate_line(analyzer, &line.text);
    let merged = dict::merge_compounds(lang, raw.clone());
    let mut parts = raw.into_iter();
    let tokens = merged
        .into_iter()
        .map(|token| {
            // Merging preserves the original text. Retain the unmerged pieces
            // so a reader can still look up each part of a compound.
            let mut consumed = 0;
            let mut components = Vec::new();
            while consumed < token.text.len() {
                let Some(part) = parts.next() else { break };
                consumed += part.text.len();
                components.push(part);
            }
            let reportable = components.iter().any(|p| p.lemma.is_some());
            if components.len() <= 1 {
                components.clear();
            }
            let lemma = token.lemma.as_ref().filter(|_| reportable);
            let bucket = lemma.and_then(|l| prior.get(l));
            let status = lemma
                .and_then(|l| knowledge.status(l, &token.text, reportable));
            json!({
                "text": token.text,
                "reading": token.reading,
                "lemma": token.lemma,
                "bucket": bucket,
                "parts": components,
                "reportable": reportable,
                "status": status
            })
        })
        .collect::<Vec<_>>();
    // Flags use analyzer lemmas to match the learner's vocabulary history.
    let flags = analyzer
        .reportable_lemmas(&line.text)
        .into_iter()
        .filter(|t| prior.get(&t.lemma) != Some(&Bucket::Known))
        .map(|t| t.lemma)
        .collect::<Vec<_>>();
    json!({"index": line.index, "tokens": tokens, "flagLemmas": flags})
}
