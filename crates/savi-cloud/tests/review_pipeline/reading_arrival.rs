use super::*;

async fn reading_arrival_contract(s: &dyn Store, user: &str) {
    let sentences = (0..57)
        .map(|n| serde_json::json!({ "text": format!("猫が歩く。{n}") }))
        .collect::<Vec<_>>();
    let document: savi_cloud::reading::Document =
        serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "title": "Automatic reading",
            "author": "QA",
            "lang": "ja",
            "sentences": sentences,
        }))
        .unwrap();
    let id = document.id.clone();
    s.reading_create(
        user,
        savi_cloud::reading::Record {
            document,
            progress: Default::default(),
            version: 1,
            updated_at_ms: 1,
        },
    )
    .await
    .unwrap();
    assert!(
        !s.review_ingest_reading(1).await.unwrap(),
        "no preparation before opt-in"
    );
    s.put_setting(user, "saviBackgroundReview", true.into(), 2)
        .await
        .unwrap();
    for _ in 0..3 {
        assert!(s.review_ingest_reading(3).await.unwrap());
    }
    assert!(
        !s.review_ingest_reading(3).await.unwrap(),
        "completed source must stop producing work"
    );
    assert_eq!(s.review_recent(user).await.unwrap().len(), 57);
    assert!(
        s.watch_review_list(user).await.unwrap().is_empty(),
        "preparation alone never admits practice"
    );
    let job = s.review_claim(5, 1000, false).await.unwrap().unwrap();
    let value = serde_json::to_value(job).unwrap();
    assert!(value["line"]["episodeId"]
        .as_str()
        .unwrap()
        .starts_with(&format!("reading:{id}:")));
    assert_eq!(value["line"]["textTiming"], "untimed");
    assert_eq!(value["line"]["lineEndMs"], 0);
    let snapshot = s.review_all_knowledge(user).await.unwrap();
    assert!(snapshot.is_empty());
    let progress = s.review_progress(user).await.unwrap();
    assert!(progress.len() <= 2, "status grouped per book: {progress:?}");
}

#[tokio::test]
async fn reading_arrival_prepares_in_bounded_batches_without_opening_review() {
    reading_arrival_contract(&InMemoryStore::default(), "a").await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_reading_arrival_and_bounded_projection_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    reading_arrival_contract(&s, "qa").await;
    s.put_setting("qa", "saviBackgroundReview", false.into(), 6)
        .await
        .unwrap();
    // Include the first sentence whose lease has now expired.
    for _ in 0..57 {
        let c = s.review_claim(2000, 1000, false).await.unwrap().unwrap();
        s.review_finish(&c, None, Some("disabled".into()), 2001)
            .await
            .unwrap();
    }
    assert!(s.review_claim(3000, 1000, false).await.unwrap().is_none());
    s.put_setting("qa", "saviBackgroundReview", true.into(), 3001)
        .await
        .unwrap();
    let mut seen = std::collections::HashSet::new();
    for _ in 0..57 {
        let c = s.review_claim(3002, 1000, false).await.unwrap().unwrap();
        assert!(seen.insert(c.id.clone()));
        s.review_finish(&c, Some(Analysis::default()), None, 3003)
            .await
            .unwrap();
    }
    assert!(s.review_claim(3004, 1000, false).await.unwrap().is_none());
    let rows = (0..1438)
        .map(|n| Knowledge {
            id: format!("seed:{n}"),
            forms: vec![format!("単語{n}")],
            meaning: "説明".repeat(900),
            source: "confirmed".into(),
            points: vec![],
        })
        .collect();
    s.review_import("baseline", rows).await.unwrap();
    assert!(s
        .review_knowledge("baseline", &[])
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        s.review_knowledge("baseline", &["単語1".into()])
            .await
            .unwrap()
            .len(),
        1
    );
    let profile = s.review_profile("baseline").await.unwrap();
    assert_eq!(profile["recordCount"], 1438);
    assert!(profile.to_string().len() < 64 * 1024);
}
