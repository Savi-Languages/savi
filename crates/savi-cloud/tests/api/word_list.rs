use super::fixtures::{app, get, post, send, T0};
use super::*;

/// Seed a vocabulary with a known shape: 12 lemmas, one exposure each except
/// `黙秘` (three, on three days) and `容疑者` (explicitly marked known).
async fn seed_word_list(app: &axum::Router) {
    let mut encounters = Vec::new();
    // Offsets are rebased onto T0 here so callers can keep writing them as
    // plain "day 1, day 2" values.
    let mut push = |id: &str, surface: &str, at: i64| {
        encounters.push(serde_json::json!({
            "id": id,
                 "lang": "ja",
                 "surface": surface,
                 "reading": null,
                 "pos": null,
            "source": null, "occurredAtMs": T0 + at, "createdAtMs": T0 + at
        }));
    };
    const DAY: i64 = 86_400_000;
    for (i, w) in [
        "容疑者",
        "弁護士",
        "判決",
        "証拠",
        "起訴",
        "供述",
        "拘留",
        "審理",
    ]
    .iter()
    .enumerate()
    {
        push(&format!("w{i}"), w, 1_000 + i as i64 * 1_000);
    }
    push("m1", "黙秘", DAY);
    push("m2", "黙秘", 2 * DAY);
    push("m3", "黙秘", 3 * DAY);

    let batch = serde_json::json!({
        "encounters": encounters,
        "actions": [{
            "id":"k1",
                "kind":"marked_known",
                "lang":"ja",
                "lemma":"容疑者",
                "pos":null,
            "source":null,
                "intervalDays":null,
                "occurredAtMs": T0 + 4 * DAY,
            "createdAtMs": T0 + 4 * DAY
        }]
    });
    let (status, body) = send(app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
}

fn lemmas(v: &serde_json::Value) -> Vec<String> {
    v["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["lemma"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn review_buckets_share_word_list_dates_and_stay_private() {
    use super::fixtures::get_as;
    let app = app();
    seed_word_list(&app).await;

    let plain = "/v2/words/ja/buckets";
    let path = "/v2/words/ja/buckets?review=true";
    let (_, legacy) = send(&app, get(plain)).await;
    assert!(legacy.get("review").is_none());
    let (_, off) = send(&app, get(&format!("{plain}?review=false"))).await;
    assert_eq!(legacy, off);
    let (status, index) = send(&app, get(path)).await;
    assert_eq!(status, StatusCode::OK, "{index}");
    assert_eq!(index["review"]["lang"], "ja");
    let dates = index["review"]["dueAtMs"].as_object().unwrap();
    assert!(dates["黙秘"].as_i64().unwrap() > 0);
    let (_, list) = send(&app, get("/v2/words/ja/list?limit=200")).await;
    for row in list["words"].as_array().unwrap() {
        let lemma = row["lemma"].as_str().unwrap();
        assert_eq!(index["buckets"][lemma], row["bucket"], "{lemma}");
        assert_eq!(
            index["review"]["dueAtMs"][lemma], row["dueAtMs"],
            "{lemma}"
        );
    }
    for request in [
        get_as(path, "other"),
        get("/v2/words/es/buckets?review=true"),
    ] {
        let (_, other) = send(&app, request).await;
        assert_eq!(other["buckets"], serde_json::json!({}));
        assert_eq!(other["review"]["dueAtMs"], serde_json::json!({}));
    }
    let update = serde_json::json!({"lang":"ja","lemma":"黙秘"});
    let (status, _) = send(&app, post("/v2/words/mark-known", update)).await;
    assert_eq!(status, StatusCode::OK);
    let (_, updated) = send(&app, get(path)).await;
    assert_ne!(index["buckets"]["黙秘"], "known");
    assert_eq!(updated["buckets"]["黙秘"], "known");
}

#[tokio::test]
async fn word_list_pages_without_losing_or_repeating_a_row() {
    // The property staged loading depends on: page 2 must continue page 1
    // exactly. Without a total order on the sort key, rows that tie can swap
    // between requests and the reader sees one twice and another never.
    let app = app();
    seed_word_list(&app).await;

    let (status, first) =
        send(&app, get("/v2/words/ja/list?limit=4&offset=0")).await;
    assert_eq!(status, StatusCode::OK, "body: {first}");
    let total = first["total"].as_u64().unwrap();
    assert!(
        total >= 9,
        "seeded vocabulary should be present, got {total}"
    );
    assert_eq!(
        first["words"].as_array().unwrap().len(),
        4,
        "limit is honoured"
    );

    let mut seen = lemmas(&first);
    let mut offset = 4;
    while (seen.len() as u64) < total {
        let (_, page) = send(
            &app,
            get(&format!("/v2/words/ja/list?limit=4&offset={offset}")),
        )
        .await;
        seen.extend(lemmas(&page));
        offset += 4;
        assert!(offset < 100, "paging must terminate");
    }
    assert_eq!(seen.len() as u64, total, "every row appears exactly once");
    let unique: std::collections::HashSet<_> = seen.iter().collect();
    assert_eq!(unique.len(), seen.len(), "no row is repeated across pages");

    // Re-requesting page 1 returns the identical page — the whole point.
    let (_, again) =
        send(&app, get("/v2/words/ja/list?limit=4&offset=0")).await;
    assert_eq!(lemmas(&again), lemmas(&first));
}

#[tokio::test]
async fn word_list_rows_carry_the_columns_the_ui_shows() {
    let app = app();
    seed_word_list(&app).await;

    let (_, body) = send(&app, get("/v2/words/ja/list?q=黙秘")).await;
    assert_eq!(body["total"], 1, "search narrows to one lemma: {body}");
    let row = &body["words"][0];
    assert_eq!(row["lemma"], "黙秘");
    assert_eq!(row["bucket"], "word_box");
    assert_eq!(row["exposures"], 3);
    assert_eq!(row["exposureDays"], 3, "three distinct UTC days");
    assert!(row["lastSeenMs"].as_i64().unwrap() > 0);
    assert!(row["proficiency"].as_f64().unwrap() >= 0.0);
    // Encounters seed memory state, so this word IS reviewable and both
    // scheduler columns are populated rather than null.
    assert!(row["urgency"].as_f64().is_some(), "row: {row}");
    assert!(row["dueAtMs"].as_i64().is_some(), "row: {row}");

    // The FSRS trio, all from the governing sense so they describe one card.
    let stability = row["stability"].as_f64().expect("stability");
    let difficulty = row["difficulty"].as_f64().expect("difficulty");
    let retrievability =
        row["retrievability"].as_f64().expect("retrievability");
    assert!(
        stability > 0.0,
        "stability is a positive number of days: {stability}"
    );
    assert!(
        (1.0..=10.0).contains(&difficulty),
        "difficulty is 1-10: {difficulty}"
    );
    assert!(
        (0.0..=1.0).contains(&retrievability),
        "retrievability is a probability"
    );
    // Three exposures is not three weeks of stability. Passive encounters DO
    // build toward maturity (see `passive_exposure_reaches_maturity_slowly`),
    // but a handful of them must not, or "known" would mean nothing.
    assert!(
        stability < 21.0,
        "three glances is not three weeks of stability"
    );
}

#[tokio::test]
async fn word_list_filters_by_bucket_including_known() {
    // Known is the bucket `/report` refuses to return, and the reason the list
    // reads `inventory_over` rather than the report.
    let app = app();
    seed_word_list(&app).await;

    let (_, known) =
        send(&app, get("/v2/words/ja/list?bucket=known&limit=50")).await;
    let names = lemmas(&known);
    assert!(
        names.contains(&"容疑者".to_string()),
        "marked-known word is listed: {names:?}"
    );
    for w in known["words"].as_array().unwrap() {
        assert_eq!(w["bucket"], "known");
    }

    let (_, new) =
        send(&app, get("/v2/words/ja/list?bucket=new&limit=50")).await;
    for w in new["words"].as_array().unwrap() {
        assert_eq!(w["bucket"], "new");
    }
    assert!(
        !lemmas(&new).contains(&"黙秘".to_string()),
        "three exposures is not New"
    );

    let (status, _) =
        send(&app, get("/v2/words/ja/list?bucket=nonsense")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(&app, get("/v2/words/ja/list?sort=nonsense")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn word_list_sorts_are_real_orderings() {
    let app = app();
    seed_word_list(&app).await;

    let (_, alpha) =
        send(&app, get("/v2/words/ja/list?sort=alpha&limit=50")).await;
    let names = lemmas(&alpha);
    let mut sorted = names.clone();
    sorted.sort();
    assert_eq!(names, sorted, "alpha is lexicographic");

    let (_, recent) =
        send(&app, get("/v2/words/ja/list?sort=recent&limit=50")).await;
    let times: Vec<i64> = recent["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["lastSeenMs"].as_i64().unwrap())
        .collect();
    assert!(
        times.windows(2).all(|p| p[0] >= p[1]),
        "recent is newest-first: {times:?}"
    );

    let (_, exposures) =
        send(&app, get("/v2/words/ja/list?sort=exposures&limit=50")).await;
    assert_eq!(lemmas(&exposures)[0], "黙秘", "the most-met word leads");

    // Unreviewable words must sort LAST under `urgent`, not first — a null
    // urgency is "no card", not "maximally urgent".
    let (_, urgent) =
        send(&app, get("/v2/words/ja/list?sort=urgent&limit=50")).await;
    let rows = urgent["words"].as_array().unwrap();
    let first_null = rows.iter().position(|w| w["urgency"].is_null());
    if let Some(i) = first_null {
        assert!(
            rows[i..].iter().all(|w| w["urgency"].is_null()),
            "nulls must form the tail, not be interleaved"
        );
    }
}

#[tokio::test]
async fn word_list_is_per_user_and_requires_auth() {
    let app = app();
    seed_word_list(&app).await;

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/v2/words/ja/list")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    let other = Request::builder()
        .uri("/v2/words/ja/list")
        .header(header::AUTHORIZATION, "Bearer dev:khalifa")
        .body(Body::empty())
        .unwrap();
    let (status, body) = send(&app, other).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["total"], 0,
        "another user's vocabulary is not visible: {body}"
    );
}
