//! Local QA worker: stdin/stdout only, no listening socket, database or
//! providers. Reuses actual dictionary, tokenizer and card handlers; never
//! serves account writes.
use axum::{body::Body, http::Request};
use http_body_util::BodyExt;
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    sync::Arc,
};
use tower::ServiceExt;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let app = build_router(Arc::new(AppState {
        store: Arc::new(InMemoryStore::default()),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: Default::default(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    }));
    for line in io::stdin().lock().lines() {
        let line = line?;
        let input: Value = serde_json::from_str(&line)?;
        let path = input["path"].as_str().unwrap_or("");
        let allowed = path.starts_with("/v2/dict/ja/")
            || matches!(path, "/v2/tokenize" | "/v2/review/card");
        let (status, body) = if !allowed || line.len() > 64 * 1024 {
            (
                400,
                json!({"error":"Only bounded dictionary, tokenizer and card \
                     previews are allowed"}),
            )
        } else {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .method(if path.starts_with("/v2/dict/") {
                            "GET"
                        } else {
                            "POST"
                        })
                        .header(
                            "authorization",
                            "Bearer dev:isolated-reading-preview",
                        )
                        .header("content-type", "application/json")
                        .body(Body::from(input["body"].to_string()))?,
                )
                .await?;
            let status = response.status().as_u16();
            let bytes = response.into_body().collect().await?.to_bytes();
            (
                status,
                serde_json::from_slice(&bytes)
                    .unwrap_or(json!({"error":"Invalid dictionary response"})),
            )
        };
        println!("{}", json!({"id":input["id"],"status":status,"body":body}));
        io::stdout().flush()?;
    }
    Ok(())
}
