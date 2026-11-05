//! Opt-in real-provider smoke evaluation. Uses synthetic text and an in-memory
//! store. No database URL, learner account, Anki or production writes.
use savi_cloud::{
    auth::Auth,
    review_pipeline::{analyze, Job, Knowledge},
    store::{InMemoryStore, Store},
    AppState,
};
use serde_json::json;
use std::sync::Arc;
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let ai = savi_cloud::ai::AiState::from_env()
        .ok_or_else(|| anyhow::anyhow!("No configured provider"))?;
    let cases = [
        (
            "known_inflection",
            "食べました。",
            vec!["食べる"],
            "eat",
            false,
        ),
        ("known_negative", "食べない。", vec!["食べる"], "eat", false),
        ("different_noun", "食べ物。", vec!["食べる"], "eat", true),
        (
            "confirmed_family",
            "つながりました。",
            vec!["つなぐ", "つながる"],
            "connect or be connected",
            false,
        ),
        (
            "uncovered_expression",
            "腹をくくった。",
            vec!["腹"],
            "belly or stomach",
            true,
        ),
        ("caption_noise", "（拍手）", vec![], "", false),
    ];
    let mut results = vec![];
    for (name, text, forms, meaning, expected_gap) in cases {
        let store = Arc::new(InMemoryStore::default());
        if !forms.is_empty() {
            store
                .review_import(
                    "fixture",
                    vec![Knowledge {
                        id: "seed".into(),
                        forms: forms.iter().map(|s| s.to_string()).collect(),
                        meaning: meaning.into(),
                        source: "confirmed".into(),
                        points: vec![],
                    }],
                )
                .await?;
        }
        let state = Arc::new(AppState {
            store,
            auth: Auth::Dev,
            analyzers: Default::default(),
            deck_cache: Default::default(),
            reading_evidence_cache: Default::default(),
            coverage_cache: Default::default(),
            distribution_cache: Default::default(),
            target_locks: Default::default(),
            drive: None,
            ai: Some(ai.clone()),
            posters: None,
            media: None,
            subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
            objects: None,
            stt: None,
            seal_key: None,
        });
        let line = serde_json::from_value(json!({
        "lang":"ja",
        "episodeId":"synthetic",
        "lineStartMs":0,
        "lineEndMs":2000,
        "lineText":text,
        "kind":"hover",
        "focus":"",
        "meaning":"",
        "reason":"",
        "dwellMs":1500
        }))?;
        let started = std::time::Instant::now();
        state
            .store
            .review_enqueue(Job::new("fixture", line, true))
            .await?;
        let claim = state
            .store
            .review_claim(savi_core::event::now_ms(), 240_000, false)
            .await?
            .expect("isolated fixture claim");
        let result = analyze(state, &claim).await;
        let report = match result {
            Ok(a) => {
                let uncovered = a
                    .targets
                    .iter()
                    .filter(|t| t.covered_by.is_none())
                    .map(|t| t.point.term.clone())
                    .collect::<Vec<_>>();
                json!({
                    "case":name,
                    "model":a.model,
                    "verified":a.verified,
                    "uncovered":uncovered,
                    "targets":a.targets,
                    "passed":!uncovered.is_empty()==expected_gap,
                    "elapsedMs":started.elapsed().as_millis()
                })
            }
            Err(e) => {
                json!({
                    "case":name,
                    "passed":false,
                    "reason":e,
                    "elapsedMs":started.elapsed().as_millis()
                })
            }
        };
        println!("{report}");
        results.push(report);
    }
    if results.iter().any(|r| r["passed"] != true) {
        anyhow::bail!("One or more evaluation cases failed")
    }
    Ok(())
}
