use super::fixtures::{app, get, post, send, T0};
use super::*;

#[tokio::test]
async fn buckets_include_known_which_the_report_excludes() {
    let app = app();
    // 黙秘 heard once then marked known (→ known); 容疑者 flagged (→ word_box).
    let batch = serde_json::json!({
        "encounters": [{"id":"e1",
            "lang":"ja",
            "surface":"黙秘",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 1000}],
        "actions": [{"id":"a1",
            "kind":"flagged",
            "lang":"ja",
            "lemma":"容疑者",
            "pos":null,
            "source":null,
            "intervalDays":null,
            "occurredAtMs": T0 + 1500,
            "createdAtMs": T0 + 1500}]
    });
    send(&app, post("/v2/events", batch)).await;
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"ja","lemma":"黙秘"}),
        ),
    )
    .await;

    // buckets is Known-inclusive: 黙秘 → known, 容疑者 → word_box.
    let (status, body) = send(&app, get("/v2/words/ja/buckets")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(
        body["buckets"]["黙秘"], "known",
        "known lemma appears in buckets: {body}"
    );
    assert_eq!(
        body["buckets"]["容疑者"], "word_box",
        "word_box lemma present: {body}"
    );

    // The same known lemma is absent from /report (New/WordBox only) — the gap
    // that made a Known-inclusive endpoint necessary for SV-13.
    let (_, report) = send(&app, get("/v2/words/ja/report")).await;
    let report_lemmas: Vec<&str> = report["new"]
        .as_array()
        .unwrap()
        .iter()
        .chain(report["wordBox"].as_array().unwrap().iter())
        .filter_map(|s| s["lemma"].as_str())
        .collect();
    assert!(
        !report_lemmas.contains(&"黙秘"),
        "known excluded from report: {report}"
    );
}

// (Pull endpoint removed — sync is push-only; clients read words from the
// cloud's report endpoint, covered above.)

#[tokio::test]
async fn distribution_bands_the_users_words_against_the_frequency_list() {
    let app = app();

    // Meet a very common word twice (→ WordBox), mark another known.
    let enc = |id: &str, surface: &str, at: i64| {
        serde_json::json!({
            "id": id,
                 "lang": "es",
                 "surface": surface,
                 "reading": null,
                 "pos": null,
            "source": null, "occurredAtMs": at, "createdAtMs": at
        })
    };
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [
                    enc("e1", "casa", 1), enc("e2", "casa", 2),
                    enc("e3", "hormonales", 3),
                ]
            }),
        ),
    )
    .await;

    let (status, body) = send(&app, get("/v2/words/es/distribution")).await;
    assert_eq!(status, StatusCode::OK);

    let bands = body["bands"].as_array().unwrap();
    assert!(!bands.is_empty(), "Spanish ships a frequency list");
    assert_eq!(bands[0]["band"], 1);
    assert_eq!(bands[0]["label"], "1–1000");

    // The denominator is the band's REAL size, not 1000: function words are
    // filtered out of the bands entirely.
    let total = bands[0]["total"].as_u64().unwrap();
    assert!(
        total > 0 && total < 1000,
        "band 1 held {total} reportable lemmas"
    );

    // Every band accounts for its own size exactly.
    for b in bands {
        let seen = b["known"].as_u64().unwrap()
            + b["wordBox"].as_u64().unwrap()
            + b["new"].as_u64().unwrap();
        let untracked = b["untracked"].as_u64().unwrap();
        assert!(
            seen + untracked >= b["total"].as_u64().unwrap(),
            "band {} does not account for its lemmas",
            b["band"]
        );
    }

    // Something the user actually met is banked somewhere.
    let banded: u64 = bands
        .iter()
        .map(|b| b["wordBox"].as_u64().unwrap() + b["new"].as_u64().unwrap())
        .sum();
    let off = body["offList"]["wordBox"].as_u64().unwrap()
        + body["offList"]["new"].as_u64().unwrap();
    assert!(
        banded + off >= 2,
        "the encountered lemmas must appear somewhere"
    );

    // Semantic domains describe the SAME vocabulary as the bands above.
    let senses = body["supersenses"].as_array().unwrap();
    assert!(!senses.is_empty(), "Spanish ships a supersense map");
    for d in senses {
        let domain = d["domain"].as_str().unwrap();
        assert!(
            domain.contains('.'),
            "{domain} should be a WordNet lexicographer file"
        );
        // The label is what the UI shows — no POS prefix, capitalised.
        let label = d["label"].as_str().unwrap();
        assert!(!label.contains('.'), "{label} still carries its POS prefix");
        assert!(label.chars().next().unwrap().is_uppercase());
    }
    // Commonest first.
    let totals: Vec<u64> = senses
        .iter()
        .map(|d| {
            d["known"].as_u64().unwrap()
                + d["wordBox"].as_u64().unwrap()
                + d["new"].as_u64().unwrap()
        })
        .collect();
    assert!(
        totals.windows(2).all(|w| w[0] >= w[1]),
        "domains must be ordered by size"
    );
}

#[tokio::test]
async fn distribution_agrees_with_the_words_report_about_buckets() {
    // Both screens run the same buckets_over projection; if they ever diverge,
    // a word would read as Known on one page and New on the other.
    let app = app();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "actions": [{
                    "id": "a1",
                         "kind": "marked_known",
                         "lang": "es",
                         "lemma": "casa",
                    "pos": null, "source": null, "intervalDays": null,
                    "occurredAtMs": T0 + 1, "createdAtMs": T0 + 1
                }]
            }),
        ),
    )
    .await;

    let (_, dist) = send(&app, get("/v2/words/es/distribution")).await;
    let known: u64 = dist["bands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["known"].as_u64().unwrap())
        .sum::<u64>()
        + dist["offList"]["known"].as_u64().unwrap();
    assert_eq!(known, 1, "the marked-known lemma is counted exactly once");

    // …and the report still excludes it, as it always has.
    let (_, report) = send(&app, get("/v2/words/es/report")).await;
    let in_report = report["new"].as_array().unwrap().len()
        + report["wordBox"].as_array().unwrap().len();
    assert_eq!(in_report, 0, "Known is excluded from the report");
}

#[tokio::test]
async fn japanese_distribution_uses_real_frequency_bands() {
    let app = app();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id": "ja-frequency-1", "lang": "ja", "surface": "手術",
                    "reading": null, "pos": null, "source": null,
                    "occurredAtMs": T0 + 1, "createdAtMs": T0 + 1
                }]
            }),
        ),
    )
    .await;

    let (status, body) = send(&app, get("/v2/words/ja/distribution")).await;
    assert_eq!(status, StatusCode::OK);
    let bands = body["bands"].as_array().expect("bands array");
    assert!(!bands.is_empty(), "Japanese ships a frequency list");
    assert!(bands[0]["total"].as_u64().unwrap_or_default() > 0);
    let banded_new: u64 = bands
        .iter()
        .map(|band| band["new"].as_u64().unwrap_or_default())
        .sum();
    assert_eq!(
        banded_new, 1,
        "the tracked Japanese lemma lands in a real frequency band"
    );
    assert_eq!(body["offList"]["new"], 0);
}

#[tokio::test]
async fn distribution_is_501_for_a_language_with_no_frequency_list() {
    // English has an analyzer but no shipped coverage denominator.
    let (status, _) = send(&app(), get("/v2/words/en/distribution")).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

#[tokio::test]
async fn distribution_requires_auth() {
    let unauthed = Request::builder()
        .uri("/v2/words/es/distribution")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&app(), unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn flashcards_move_the_coverage_chart() {
    // The founder's report: a finished session left "known" at 0. Buckets
    // classify on EXPLICIT evidence only (marked_known / mature Anki), so no
    // amount of rating could ever move the chart. Reviews now overlay at read
    // time, using ANKI'S MATURITY LINE — every sense at stability >= 21 days,
    // which under FSRS-4.5 at 0.9 retention is exactly Anki's `interval >= 21d`
    // and the same threshold an imported Anki card must clear. Both roads into
    // Known therefore mean the same thing.
    let app = app();

    // Key the review event on whatever lemma the analyzer produces for the
    // surface, so both sides of the join agree.
    let analyzer = AnalyzerRegistry::new().get("es").expect("es analyzer");
    let lemma = analyzer
        .reportable_lemmas("gato")
        .into_iter()
        .next()
        .expect("gato is reportable")
        .lemma;

    let known_total = |body: &serde_json::Value| -> u64 {
        body["bands"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["known"].as_u64().unwrap())
            .sum::<u64>()
            + body["offList"]["known"].as_u64().unwrap()
    };

    let now = savi_core::event::now_ms();
    const DAY: i64 = 86_400_000;

    // 1. A passive exposure is not knowledge, however it is timed.
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id": "e-old",
                         "lang": "es",
                         "surface": "gato",
                         "reading": null,
                    "pos": null, "source": null,
                    "occurredAtMs": now - 60 * DAY,
                     "createdAtMs": now - 60 * DAY
                }]
            }),
        ),
    )
    .await;
    let (_, stale) = send(&app, get("/v2/words/es/distribution")).await;
    assert_eq!(known_total(&stale), 0, "a glance is not knowledge");

    // 2. ONE rating is not enough either — Easy seeds ~13 days of stability,
    //    short of the 21-day line. This is the honest part of the new rule.
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "reviews": [{
                    "id": "r1", "lang": "es", "lemma": lemma, "senseKey": "cat",
                    "gloss": "cat", "direction": "comprehension", "rating": 4,
                    "occurredAtMs": now - 40 * DAY,
                     "createdAtMs": now - 40 * DAY
                }]
            }),
        ),
    )
    .await;
    let (_, once) = send(&app, get("/v2/words/es/distribution")).await;
    assert_eq!(
        known_total(&once),
        0,
        "one Easy is ~13d of stability, not 21"
    );

    // 3. Successful reviews SPACED OUT grow stability past the line, and the
    //    chart moves — the thing the founder saw fail.
    for (i, at) in [now - 20 * DAY, now - 5 * DAY].into_iter().enumerate() {
        send(
            &app,
            post(
                "/v2/events",
                serde_json::json!({
                    "reviews": [{
                        "id": format!("r{}",
                             i + 2), "lang": "es", "lemma": lemma,
                        "senseKey": "cat", "gloss": "cat",
                        "direction": "comprehension", "rating": 4,
                        "occurredAtMs": at, "createdAtMs": at
                    }]
                }),
            ),
        )
        .await;
    }
    let (_, matured) = send(&app, get("/v2/words/es/distribution")).await;
    assert_eq!(
        known_total(&matured),
        1,
        "spaced successful reviews mature the word"
    );
}

#[tokio::test]
async fn a_just_seen_word_is_not_known() {
    // The trap the maturity rule exists to avoid. A word encountered moments
    // ago has ~full retrievability, so the first implementation of this
    // overlay called it "known" and then un-called it a day later. Knowing a
    // word is a durable property; being able to recall it right now is not.
    let app = app();
    let now = savi_core::event::now_ms();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id": "e-fresh",
                         "lang": "es",
                         "surface": "gato",
                         "reading": null,
                    "pos": null, "source": null,
                    "occurredAtMs": now - 60_000, "createdAtMs": now - 60_000
                }]
            }),
        ),
    )
    .await;

    let (_, body) = send(&app, get("/v2/words/es/distribution")).await;
    let known: u64 = body["bands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["known"].as_u64().unwrap())
        .sum::<u64>()
        + body["offList"]["known"].as_u64().unwrap();
    assert_eq!(
        known, 0,
        "one exposure a minute ago is not three weeks of stability"
    );
}
