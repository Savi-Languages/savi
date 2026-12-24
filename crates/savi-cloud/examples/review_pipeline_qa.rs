//! Isolated, synthetic manual UI QA. No provider keys or production database.
//! cargo run -p savi-cloud --example review_pipeline_qa
use savi_cloud::{
    auth::Auth,
    review_pipeline::*,
    store::{InMemoryStore, Store},
    AppState,
};
use std::sync::Arc;
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let store = Arc::new(InMemoryStore::default());
    let state = Arc::new(AppState {
        store: store.clone(),
        auth: Auth::Dev,
        analyzers: Default::default(),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    let user = "review-qa";
    for key in [
        "saviBackgroundReview",
        "saviSavePausedHovers",
        "saviAutoAdmit",
    ] {
        store.put_setting(user, key, true.into(), 1).await?;
    }
    store
        .put_setting(user, "saviDailyAdmissions", 20.into(), 1)
        .await?;
    for (n, (text, term)) in [
        ("食べました。", "食べる"),
        ("食べ物です。", "食べ物"),
        ("図書館です。", "図書館"),
    ]
    .iter()
    .enumerate()
    {
        let line = serde_json::from_value(serde_json::json!({
        "lang":"ja",
        "episodeId":"qa-episode",
        "show":"Vocabulary QA",
        "episodeTitle":"Synthetic episode",
        "lineStartMs":1000+n as i64*3000,
        "lineEndMs":3000+n as i64*3000,
        "lineText":text,
        "kind":"hover",
        "dwellMs":1800
        }))?;
        let job = Job::new(user, line, true);
        let cs = candidates(&state.analyzers, text);
        let c = cs
            .iter()
            .find(|c| c.point.forms.iter().any(|f| f == term))
            .unwrap();
        store.review_enqueue(job.clone()).await?;
        let claim = store.review_claim(100, 1000, false).await?.unwrap();
        let a = Analysis {
            targets: vec![Target {
                familiarity: if n == 2 {
                    Familiarity::Uncertain
                } else {
                    Familiarity::LikelyUnfamiliar
                },
                point: c.point.clone(),
                quote: c.quote.clone(),
                reason: "Synthetic fixture for review behavior; not an AI \
                     accuracy test."
                    .into(),
                covered_by: None,
            }],
            ..Default::default()
        };
        store.review_finish(&claim, Some(a), None, 101).await?;
        store.review_publish(user, &job.id, 102).await?;
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:54585").await?;
    // Run an actual batch after seeding so QA also exercises health.
    drain(state.clone()).await?;
    println!(
        "Synthetic review QA at 127.0.0.1:54585; token dev:review-qa. Data is \
             in memory only."
    );
    axum::serve(listener, savi_cloud::build_router(state)).await?;
    Ok(())
}
