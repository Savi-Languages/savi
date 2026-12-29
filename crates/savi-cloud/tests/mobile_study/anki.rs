use super::fixtures::{app_with, request};
use super::*;

#[tokio::test]
async fn malformed_optional_anki_snapshot_does_not_break_word_tools() {
    assert_untrusted_snapshot("invalid").await;
}

#[tokio::test]
async fn wrong_language_snapshot_does_not_imply_a_complete_history() {
    let raw = serde_json::json!({
        "lang": "es", "observedAtMs": savi_core::event::now_ms(),
        "entries": []
    });
    assert_untrusted_snapshot(&raw.to_string()).await;
}

async fn assert_untrusted_snapshot(raw: &str) {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    store
        .watch_context_put("learner-a", "anki:ja", raw)
        .await
        .unwrap();
    store
        .put_setting(
            "learner-a",
            "saviRecordedHistoryComplete",
            serde_json::json!(true),
            1,
        )
        .await
        .unwrap();
    let router = app_with(store, None);
    let (status, a) = request(
        router.clone(),
        "/v2/study/episode",
        serde_json::json!({"episodeId":"ep",
        "lang":"ja",
    "lines":[{"index":0,"text":"食べる。"}]}),
    )
    .await;
    assert_eq!(status, 200, "{a}");
    let tokens = a["annotated"]["lines"][0]["tokens"].as_array().unwrap();
    assert!(tokens.iter().any(|t| t["status"] == "no_evidence"));
    let (_, c) = request(
        router,
        "/v2/study/coverage",
        serde_json::json!({"lang":"ja",
    "terms":[{"lemma":"食べる","surface":"食べる","reportable":true}]}),
    )
    .await;
    assert_eq!(c["labels"][0]["status"], "no_evidence");
}

#[tokio::test]
async fn episode_knowledge_uses_anki_and_keeps_merged_grammar_neutral() {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let snapshot = serde_json::json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
    "entries":[
        {
            "text":"来る",
            "method":"explicit expression",
            "intervalDays":60,
            "reviewed":true,
            "suspended":false
            },
        {
            "text":"食べる",
            "method":"explicit expression",
            "intervalDays":4,
            "reviewed":true,
            "suspended":false
        }
    ]});
    store
        .watch_context_put("learner-a", "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let (_, result) = request(
        app_with(store.clone(), None),
        "/v2/study/episode",
        serde_json::json!({
            "episodeId":"ep",
            "lang":"ja",
            "lines":[{"index":0,"text":"来ました。食べました。"}]
        }),
    )
    .await;
    let tokens = result["annotated"]["lines"][0]["tokens"]
        .as_array()
        .unwrap();
    assert_eq!(
        tokens.iter().find(|t| t["text"] == "来").unwrap()["status"],
        "known"
    );
    assert_eq!(
        tokens.iter().find(|t| t["text"] == "食べ").unwrap()["status"],
        "studied"
    );
    let ending = tokens.iter().find(|t| t["text"] == "ました").unwrap();
    assert_eq!(ending["reportable"], false);
    assert!(ending["status"].is_null());
    assert!(store.streams("learner-a", "ja").await.unwrap().1.is_empty());
}

#[tokio::test]
async fn episode_knowledge_ignores_sentences_suspension_and_stale_snapshots() {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let now = savi_core::event::now_ms();
    let body = serde_json::json!({
        "episodeId":"ep",
        "lang":"ja",
        "lines":[{"index":0,"text":"来ました。"}]
    });
    for (text, suspended, reviewed, observed, expected) in [
        ("日本に来た", false, true, now, "no_evidence"),
        ("来る", true, true, now, "studied"),
        ("来る", false, false, now, "studied"),
        ("来る", false, true, now - 31 * 86400000, "no_evidence"),
        ("来る", false, true, now + 86400000, "no_evidence"),
    ] {
        let snapshot = serde_json::json!({"lang":"ja",
            "observedAtMs":observed,
        "entries":[
            {
                "text":text,
                "method":"fixture",
                "intervalDays":60,
                "reviewed":reviewed,
                "suspended":suspended
            }
        ]});
        store
            .watch_context_put("learner-a", "anki:ja", &snapshot.to_string())
            .await
            .unwrap();
        let (_, result) = request(
            app_with(store.clone(), None),
            "/v2/study/episode",
            body.clone(),
        )
        .await;
        assert_eq!(
            result["annotated"]["lines"][0]["tokens"][0]["status"],
            expected
        );
    }
    assert!(store.streams("learner-a", "ja").await.unwrap().1.is_empty());
}
