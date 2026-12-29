use super::fixtures::{app_with_ai, item, req, BaselineTutor};
use super::*;

#[tokio::test]
async fn anki_examples_prefer_exact_targets_and_drop_trivial_duplicate_matches()
{
    let tutor = Arc::new(BaselineTutor::default());
    let a = app_with_ai(Some(savi_cloud::ai::AiState::from_parts(
        vec![savi_cloud::ai::ChatProvider::new("anthropic", true, "test")],
        vec![],
        tutor.clone(),
    )));
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/settings/saviSavePausedHovers",
        serde_json::json!({"value":true,"updatedAtMs":1}),
    )
    .await;
    req(
        &a,
        "Bearer dev:a",
        "PUT",
        "/v2/watch-review/knowledge",
        serde_json::json!({
            "lang":"ja",
            "observedAtMs":savi_core::event::now_ms(),
            "entries":[
                {"text":"手",
                    "method":"highlighted target",
                    "intervalDays":100,
                    "suspended":false,
                    "reviewed":true},
                {"text":"手間",
                    "method":"highlighted target",
                    "intervalDays":100,
                    "suspended":false,
                    "reviewed":true},
                {"text":"気",
                    "method":"highlighted target",
                    "intervalDays":100,
                    "suspended":false,
                    "reviewed":true},
                {"text":"準備に手間取った",
                    "method":"whole card prompt",
                    "intervalDays":10,
                    "suspended":false,
                    "reviewed":true},
                {"text":"手間取る",
                    "method":"highlighted target",
                    "intervalDays":1,
                    "suspended":true,
                    "reviewed":false},
                {"text":"手間取る",
                    "method":"highlighted target",
                    "intervalDays":60,
                    "suspended":false,
                    "reviewed":true},
                {"text":"仕事に手間取る",
                    "method":"whole card prompt",
                    "intervalDays":30,
                    "suspended":false,
                    "reviewed":true}
            ]
        }),
    )
    .await;
    let mut hover = item();
    hover["kind"] = "hover".into();
    hover["dwellMs"] = 1500.into();
    hover["focus"] = "".into();
    hover["lineText"] = "準備に手間取った".into();
    assert_eq!(
        req(
            &a,
            "Bearer dev:a",
            "POST",
            "/v2/watch-review",
            hover.clone()
        )
        .await
        .0,
        StatusCode::SERVICE_UNAVAILABLE
    );

    hover["lineStartMs"] = 5000.into();
    hover["lineEndMs"] = 7000.into();
    hover["lineText"] = "気がする".into();
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", hover)
            .await
            .0,
        StatusCode::SERVICE_UNAVAILABLE
    );

    let calls = tutor.0.lock().unwrap();
    let examples = calls[0]["relatedAnkiStudyExamples"].as_array().unwrap();
    let texts: Vec<_> = examples
        .iter()
        .map(|entry| entry["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        texts,
        vec!["手間取る", "準備に手間取った", "仕事に手間取る"]
    );
    assert_eq!(examples[0]["intervalDays"], 60);
    assert_eq!(examples[0]["reviewed"], true);
    let single_character_examples =
        calls[1]["relatedAnkiStudyExamples"].as_array().unwrap();
    assert_eq!(single_character_examples[0]["text"], "気");
}
