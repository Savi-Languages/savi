use super::fixtures::{app, post, send};
use super::gloss::gloss_line;
use super::*;

/// **Hearing a word is not knowing it.**
///
/// Founder report: `arreglar`, `iglesia`, `pastor`, `cortar` and `metió` all
/// read as near-100% recall and went unglossed within five minutes of watching
/// — words he does not know. All five lemmatize correctly, so this is not the
/// lemma gap; it is what the gloss decision asks.
///
/// It asks `proficiency`, which is RETRIEVABILITY at `now` — the model's
/// estimate that you could recall the word this second. A passive encounter
/// seeds a card anchored at that instant, so minutes later retrievability is
/// ~0.999 and every threshold in `(0,1)` is cleared. The word is suppressed
/// precisely when the learner most needs it, and re-suppressed on every repeat,
/// which is why a whole episode's new vocabulary can vanish at once.
///
/// The distribution chart hit this exact trap and fixed it by asking for
/// MATURITY (stability ≥ 21 days) instead — durable knowledge rather than a
/// momentary state. Its docs say so in as many words: *"a word met five minutes
/// ago read as known."* The gloss path never got the same treatment.
#[tokio::test]
async fn a_word_heard_minutes_ago_is_still_glossed() {
    let app = app();
    let now = savi_core::event::now_ms();

    // One passive exposure, five minutes ago — the shape of watching an
    // episode.
    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"heard-1",
                        "lang":"es",
                        "surface":"iglesia",
                        "reading":null,
                        "pos":null,
                    "source":"episode:1:line:7",
                    "occurredAtMs": now - 5 * 60_000,
                     "createdAtMs": now - 5 * 60_000
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    let word = &body["words"][0];
    assert_eq!(word["lemma"], "iglesia", "body: {body}");
    assert!(
        word["skip"].is_null(),
        "hearing a word once, five minutes ago, must not mark it known: {body}"
    );
}

/// The same word after ONE exposure a month ago is still not known — the point
/// is durable evidence, not recency in either direction. Without this, "fix"
/// the test above by inverting the rule and a word you genuinely learned years
/// ago starts being glossed forever.
#[tokio::test]
async fn a_word_heard_once_long_ago_is_also_still_glossed() {
    let app = app();
    let now = savi_core::event::now_ms();
    const DAY: i64 = 86_400_000;

    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"heard-old",
                        "lang":"es",
                        "surface":"iglesia",
                        "reading":null,
                        "pos":null,
                    "source":null,
                    "occurredAtMs": now - 30 * DAY,
                     "createdAtMs": now - 30 * DAY
                }]
            }),
        ),
    )
    .await;

    let (_, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert!(
        word_skip(&body).is_null(),
        "one exposure is not knowledge, ever: {body}"
    );
}

/// …and the other direction, which is what stops the fix from being "gloss
/// everything": a word the learner explicitly marked known stays suppressed.
#[tokio::test]
async fn an_explicitly_known_word_stays_suppressed() {
    let app = app();
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"iglesia"}),
        ),
    )
    .await;

    let (_, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert_eq!(
        word_skip(&body),
        "known",
        "a deliberate mark must still win: {body}"
    );
}

/// The founder's counter to a maturity gate, pinned: a word learned LAST WEEK
/// has stability far under 21 days and is still learned.
///
/// The first fix for "hearing is not knowing" required maturity, and the
/// founder rejected it: "I should know a lot of words that are not mature
/// yet." The replacement gates on the meaning having been PRESENTED — so a
/// word whose gloss was on screen an hour ago, recall still high, suppresses
/// today. Under the maturity gate this test fails, which is exactly why it
/// exists: it blocks that gate from coming back.
#[tokio::test]
async fn a_recently_learned_immature_word_is_still_suppressed() {
    let app = app();
    let now = savi_core::event::now_ms();

    // The meaning was PRESENTED: a glossed encounter, label on screen, an hour
    // ago. Stability is the seed (~0.5 days) — nowhere near mature.
    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"gl-1",
                        "lang":"es",
                        "surface":"iglesia",
                        "reading":null,
                        "pos":null,
                    "source":"episode:1:line:3",
                        "encounterContext":"glossed",
                        "gloss":"church",
                    "occurredAtMs": now - 3_600_000,
                     "createdAtMs": now - 3_600_000
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (_, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert_eq!(
        word_skip(&body),
        "known",
        "meaning seen an hour ago + recall above threshold must suppress, \
         however immature the card: {body}"
    );
}

/// The reviewer road still suppresses — reviews present the meaning too.
#[tokio::test]
async fn a_word_matured_through_reviews_is_suppressed() {
    let app = app();
    let now = savi_core::event::now_ms();
    const DAY: i64 = 86_400_000;

    let analyzer = AnalyzerRegistry::new().get("es").expect("es analyzer");
    let lemma = analyzer
        .reportable_lemmas("iglesia")
        .into_iter()
        .next()
        .unwrap()
        .lemma;

    // Spaced successful reviews grow stability past the 21-day maturity line —
    // the same ladder `words/distribution` uses to call a word Known.
    for (i, at) in [now - 40 * DAY, now - 20 * DAY, now - 5 * DAY]
        .into_iter()
        .enumerate()
    {
        let (status, body) = send(
            &app,
            post(
                "/v2/events",
                serde_json::json!({
                    "reviews": [{
                        "id": format!("rev-{i}"), "lang": "es", "lemma": lemma,
                        "senseKey": "church", "gloss": "church",
                        "direction": "comprehension", "rating": 4,
                        "occurredAtMs": at, "createdAtMs": at
                    }]
                }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    }

    let (_, body) =
        send(&app, gloss_line("Vamos a la iglesia.", &["iglesia"])).await;
    assert_eq!(
        word_skip(&body),
        "known",
        "a word earned through spaced review must stay suppressed: {body}"
    );
}

fn word_skip(body: &serde_json::Value) -> &serde_json::Value {
    &body["words"][0]["skip"]
}
