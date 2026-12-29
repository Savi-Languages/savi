use super::fixtures::{app, get, post, send};
use super::*;

/// The review page's headline number: words CLEARED today, not words owed.
///
/// Counted DISTINCT, because relearning re-shows a lapsed word later in the
/// same session — counting rows would tell someone they reviewed 3 words when
/// they cleared 2, inflating the one number that is supposed to be earned.
///
/// And measured from the instant the CLIENT calls midnight: the server does no
/// calendar arithmetic, so a UTC-3 learner's evening session is not filed as
/// tomorrow's work.
#[tokio::test]
async fn the_overview_counts_distinct_words_reviewed_since_the_clients_midnight(
) {
    let app = app();
    let now = savi_core::event::now_ms();
    const HOUR: i64 = 3_600_000;
    let midnight = now - 9 * HOUR;

    let rate = |id: &str, lemma: &str, at: i64| {
        serde_json::json!({
            "reviews": [{
                "id": id, "lang": "es", "lemma": lemma, "senseKey": "s",
                "gloss": "g", "direction": "comprehension", "rating": 3,
                "occurredAtMs": at, "createdAtMs": at
            }]
        })
    };
    // Yesterday evening — before the client's midnight, so not today's work.
    send(
        &app,
        post("/v2/events", rate("r-old", "perro", now - 12 * HOUR)),
    )
    .await;
    // Today: two distinct words, one of them graded twice (a lapse re-shown).
    send(
        &app,
        post("/v2/events", rate("r-1", "iglesia", now - 5 * HOUR)),
    )
    .await;
    send(
        &app,
        post("/v2/events", rate("r-2", "iglesia", now - 4 * HOUR)),
    )
    .await;
    let (status, body) = send(
        &app,
        post("/v2/events", rate("r-3", "nube", now - 3 * HOUR)),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, body) = send(
        &app,
        get(&format!(
            "/v2/review/es/overview?reviewedSinceMs={midnight}"
        )),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(
        body["reviewedSince"], 2,
        "two distinct words today; the re-shown lapse counts once and \
         yesterday \
             is excluded: {body}"
    );

    // No instant, no claim — absent rather than 0, which would read as "you
    // have done nothing today" to a client that simply didn't ask.
    let (_, body) = send(&app, get("/v2/review/es/overview")).await;
    assert!(
        body.get("reviewedSince").is_none(),
        "unasked must not answer zero: {body}"
    );
}

/// A scene is retrieval, and the counter has to say so (SV-10).
///
/// Counting only `review_events` told a learner who had spent an afternoon in
/// situation practice that they had reviewed nothing — wrong, and the wrong
/// thing to tell them. What counts is what they PRODUCED: reading a word an
/// NPC said is exposure, and a scene where the learner said nothing is not a
/// day's work.
#[tokio::test]
async fn the_overview_counts_words_the_learner_produced_in_a_scene() {
    let app = app();
    let now = savi_core::event::now_ms();
    const HOUR: i64 = 3_600_000;
    let midnight = now - 9 * HOUR;

    let heard = |lang: &str, text: &str, source: &str, at: i64| {
        serde_json::json!({ "lang": lang,
         "text": text,
         "source": source,
     "occurredAtMs": at })
    };
    // Said out loud by the learner, in one scene.
    send(
        &app,
        post(
            "/v2/events/heard",
            heard("es", "quiero facturar", "chat:spoken:s1", now - 2 * HOUR),
        ),
    )
    .await;
    // Copied off the screen — weaker evidence, but still uttered, so it counts.
    send(
        &app,
        post(
            "/v2/events/heard",
            heard("es", "maleta", "chat:echo:s1", now - 2 * HOUR),
        ),
    )
    .await;
    // The NPC's line, shown and voiced. Exposure, not retrieval.
    send(
        &app,
        post(
            "/v2/events/heard",
            heard("es", "aeropuerto", "chat:read:s1", now - 2 * HOUR),
        ),
    )
    .await;
    let (status, body) = send(
        &app,
        post(
            "/v2/events/heard",
            heard("es", "aeropuerto", "chat:heard:s1", now - 2 * HOUR),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, body) = send(
        &app,
        get(&format!(
            "/v2/review/es/overview?reviewedSinceMs={midnight}"
        )),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(
        body["reviewedSince"], 3,
        "quiero + facturar + maleta; the NPC's own word is not the learner's \
             work: {body}"
    );
}

/// A word both drilled and used in a scene is ONE word.
#[tokio::test]
async fn a_word_reviewed_and_then_spoken_is_counted_once() {
    let app = app();
    let now = savi_core::event::now_ms();
    const HOUR: i64 = 3_600_000;
    let midnight = now - 9 * HOUR;

    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "reviews": [{
                    "id": "r-dup",
                         "lang": "es",
                         "lemma": "maleta",
                         "senseKey": "s",
                    "gloss": "g", "direction": "comprehension", "rating": 3,
                    "occurredAtMs": now - 5 * HOUR,
                     "createdAtMs": now - 5 * HOUR
                }]
            }),
        ),
    )
    .await;
    send(
        &app,
        post(
            "/v2/events/heard",
            serde_json::json!({
                "lang": "es", "text": "maleta", "source": "chat:spoken:s1",
                "occurredAtMs": now - 2 * HOUR
            }),
        ),
    )
    .await;

    let (_, body) = send(
        &app,
        get(&format!(
            "/v2/review/es/overview?reviewedSinceMs={midnight}"
        )),
    )
    .await;
    assert_eq!(
        body["reviewedSince"], 1,
        "one word, two ways of meeting it: {body}"
    );
}

// ── SV-26: the Level-2 projection cache ────────────────────────────────────
