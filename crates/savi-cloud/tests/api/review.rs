use super::fixtures::{app, get, post, send, session, T0};
use super::*;

/// Two Spanish glossed encounters far in the past — both words are due.
fn seed_review_batch() -> serde_json::Value {
    serde_json::json!({
        "encounters": [
            {"id":"g1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
             "encounterContext":"glossed",
                 "gloss":"cloud",
                 "occurredAtMs": T0 + 1000,
                 "createdAtMs": T0 + 1000},
            {"id":"g2",
                "lang":"es",
                "surface":"llevar",
                "reading":null,
                "pos":null,
                "source":null,
             "encounterContext":"glossed",
                 "gloss":"to carry",
                 "occurredAtMs": T0 + 2000,
             "createdAtMs": T0 + 2000}
        ]
    })
}

#[tokio::test]
async fn review_session_serves_urgency_ranked_cards_with_stored_labels() {
    let app = app();
    let (status, body) =
        send(&app, post("/v2/events", seed_review_batch())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    let (status, session) =
        send(&app, get("/v2/review/es/session?size=10")).await;
    assert_eq!(status, StatusCode::OK, "body: {session}");
    let cards = session["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 2, "both due words selected: {session}");
    assert!(session["backlogSize"].as_u64().unwrap() >= 2);
    assert!(session["throughputPerDay"].as_f64().unwrap() > 0.0);
    for card in cards {
        assert_eq!(card["direction"], "comprehension");
        let senses = card["senses"].as_array().unwrap();
        assert_eq!(senses.len(), 1);
        assert_eq!(
            senses[0]["generated"], false,
            "stored label, not AI: {card}"
        );
        assert!(!senses[0]["gloss"].as_str().unwrap().is_empty());
        assert!(
            senses[0]["retrievability"].as_f64().unwrap() < 0.9,
            "due card"
        );
    }
    let glosses: Vec<&str> = cards
        .iter()
        .map(|c| c["senses"][0]["gloss"].as_str().unwrap())
        .collect();
    assert!(
        glosses.contains(&"cloud") && glosses.contains(&"to carry"),
        "{session}"
    );

    // Production mode serves the same pairs in the other direction; an
    // unknown mode is a 400.
    let (status, prod) =
        send(&app, get("/v2/review/es/session?size=10&mode=production")).await;
    assert_eq!(status, StatusCode::OK, "body: {prod}");
    assert_eq!(prod["cards"].as_array().unwrap().len(), 2);
    assert_eq!(prod["cards"][0]["direction"], "production");
    let (status, _) =
        send(&app, get("/v2/review/es/session?mode=nonsense")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn review_ratings_ingest_and_raise_proficiency() {
    let app = app();
    send(&app, post("/v2/events", seed_review_batch())).await;

    let (_, before) = send(&app, get("/v2/words/es/proficiency")).await;
    let p_before = before["proficiency"]["nube"].as_f64().unwrap();
    assert!(p_before < 0.9, "long-unseen word is weak: {before}");

    // Rate nube Good just now (client-generated UUID + paired review-context
    // encounter, exactly what the UI's offline queue sends).
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let batch = serde_json::json!({
        "encounters": [
            {"id":"re1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":Some("review:session"),
             "encounterContext":"review_comprehension",
                 "gloss":"cloud",
                 "occurredAtMs":now,
             "createdAtMs":now}
        ],
        "reviews": [
            {"id":"r1",
                "lang":"es",
                "lemma":"nube",
                "senseKey":"cloud",
                "gloss":"cloud",
             "direction":"comprehension",
                 "rating":3,
                 "occurredAtMs":now,
             "createdAtMs":now}
        ]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["stored"], 2);

    let (_, after) = send(&app, get("/v2/words/es/proficiency")).await;
    let p_after = after["proficiency"]["nube"].as_f64().unwrap();
    assert!(
        p_after > p_before,
        "rating must raise proficiency: {p_before} → {p_after}"
    );
    assert!(p_after > 0.9, "just-reviewed word is fresh: {after}");
}

#[tokio::test]
async fn review_overview_histogram_covers_all_candidates() {
    let app = app();
    send(&app, post("/v2/events", seed_review_batch())).await;

    let (status, body) = send(&app, get("/v2/review/es/overview")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["backlogSize"], 2);
    let total: u64 = body["histogram"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["count"].as_u64().unwrap())
        .sum();
    assert_eq!(total, 2, "every candidate lands in a bin: {body}");

    // Auth required like every other read endpoint.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v2/review/es/overview")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}
