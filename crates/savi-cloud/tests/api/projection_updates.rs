use super::fixtures::{app, app_with_state, get, post, send, T0};
use super::gloss::gloss_line;
use super::*;

/// Every review-flavoured read used to replay the user's ENTIRE encounter
/// history from scratch. Tolerable at page cadence; fatal for SV-40, which
/// asks a question per subtitle line — ~900 full folds an episode.
///
/// Reads of the same (user, lang) must therefore share one fold.
#[tokio::test]
async fn repeated_reads_share_one_projection() {
    let (app, state) = app_with_state();
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;
    let before = state.deck_cache.builds("leon", "es");

    for _ in 0..5 {
        let (status, _) =
            send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;
        assert_eq!(status, StatusCode::OK);
    }

    assert_eq!(
        state.deck_cache.builds("leon", "es") - before,
        1,
        "five reads must fold the history once, not five times"
    );
}

/// The cache is a CACHE: new evidence has to be visible, or a word marked
/// known mid-episode would keep its label until a redeploy. Invalidation keys
/// off rows ACTUALLY stored — ingest is `ON CONFLICT DO NOTHING`, so a replayed
/// batch changes nothing and must not force a re-fold.
#[tokio::test]
async fn ingesting_new_evidence_refolds_but_a_replay_does_not() {
    let (app, state) = app_with_state();
    send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await; // prime
    let after_prime = state.deck_cache.builds("leon", "es");

    // New evidence → the next read must see it.
    let (status, body) = send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let (_, body) =
        send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;
    assert_eq!(
        body["words"][0]["skip"], "known",
        "a fresh mark-known must apply: {body}"
    );
    let after_evidence = state.deck_cache.builds("leon", "es");
    assert!(after_evidence > after_prime, "new evidence must invalidate");

    // A replayed batch stores nothing — no re-fold.
    let replay = serde_json::json!({
        "encounters": [{"id":"e1",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 1000}],
        "actions": []
    });
    // first time: stores 1
    send(&app, post("/v2/events", replay.clone())).await;
    let after_first = state.deck_cache.builds("leon", "es");
    send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;
    let baseline = state.deck_cache.builds("leon", "es");

    send(&app, post("/v2/events", replay)).await; // identical UUID → stores 0
    send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;

    assert_eq!(
        state.deck_cache.builds("leon", "es"),
        baseline,
        "a replayed batch stores no rows and must not invalidate \
             (after_first={after_first})"
    );
}

/// The cache must not let one user read another's deck.
#[tokio::test]
async fn the_projection_cache_is_per_user() {
    let app = app();
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;

    let other = Request::builder()
        .method("POST")
        .uri("/v2/gloss")
        .header(header::AUTHORIZATION, "Bearer dev:khalifa")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({"lang":"es","glossLang":"en","line":"Yo no \
             sabía \
                 nada.","words":["sabía"]})
            .to_string(),
        ))
        .unwrap();
    let (status, body) = send(&app, other).await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert!(
        body["words"][0]["skip"].is_null(),
        "leon's marked-known word must not leak into khalifa's decisions: \
             {body}"
    );
}

/// The delta fold: after the first fold, a new batch must be folded ONTO the
/// existing deck, not trigger another whole-history replay. This is the ~90x
/// that separates "fewer folds" from "cheap folds".
#[tokio::test]
async fn new_events_fold_onto_the_existing_deck_instead_of_replaying() {
    let (app, state) = app_with_state();
    send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await; // cold fold
    let full_after_prime = state.deck_cache.full_folds("leon", "es");

    for i in 0..3 {
        let at = T0 + 10_000 + i * 1000;
        let batch = serde_json::json!({
            "encounters": [{"id":format!("d{i}"),
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": at,
                "createdAtMs": at}],
            "actions": []
        });
        let (status, body) = send(&app, post("/v2/events", batch)).await;
        assert_eq!(status, StatusCode::OK, "body: {body}");
        send(&app, gloss_line("Yo no sabía nada.", &["sabía"])).await;
    }

    assert_eq!(
        state.deck_cache.full_folds("leon", "es"),
        full_after_prime,
        "in-order batches must take the delta path, never a whole-history \
             replay"
    );
    assert!(
        state.deck_cache.builds("leon", "es") > 1,
        "the deck must actually have been refreshed for each batch"
    );
}

/// A BACKDATED event breaks the delta path's precondition — FSRS is
/// path-dependent, so it has to be replayed in its true position. The cache
/// must notice and rebuild, and the answer must match a fold that never
/// cached at all.
///
/// Real sources: an Anki seed import writes historical events, and a device
/// that was offline pushes a batch older than what already synced.
#[tokio::test]
async fn a_backdated_event_forces_a_rebuild_and_matches_an_uncached_fold() {
    let (app, state) = app_with_state();

    let recent = serde_json::json!({
        "encounters": [{"id":"r1",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 900_000,
            "createdAtMs": T0 + 900_000}],
        "actions": []
    });
    send(&app, post("/v2/events", recent.clone())).await;
    // fold, watermark set
    send(&app, gloss_line("Una nube gris.", &["nube"])).await;
    let full_before = state.deck_cache.full_folds("leon", "es");

    // Now a batch stamped EARLIER than what is already folded.
    let backdated = serde_json::json!({
        "encounters": [{"id":"b1",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 950_000}],
        "actions": []
    });
    send(&app, post("/v2/events", backdated.clone())).await;
    let (_, cached) = send(&app, gloss_line("Una nube gris.", &["nube"])).await;

    assert!(
        state.deck_cache.full_folds("leon", "es") > full_before,
        "a backdated arrival must force a whole-history replay"
    );

    // Same events, never cached: the two must agree exactly.
    let fresh_app = app_with_state().0;
    send(&fresh_app, post("/v2/events", recent)).await;
    send(&fresh_app, post("/v2/events", backdated)).await;
    let (_, uncached) =
        send(&fresh_app, gloss_line("Una nube gris.", &["nube"])).await;

    // Compared with a tolerance, not exactly: proficiency is retrievability at
    // the REQUEST's `now`, and these two requests are milliseconds apart, so
    // the last few float digits legitimately differ. A real fold divergence
    // (a dropped or double-counted event) moves this far more than 1e-9.
    let (a, b) = (
        cached["words"][0]["proficiency"].as_f64().unwrap(),
        uncached["words"][0]["proficiency"].as_f64().unwrap(),
    );
    assert!(
        (a - b).abs() < 1e-9,
        "a rebuilt deck must equal one folded from scratch\ncached:   \
             {cached}\nuncached: {uncached}"
    );
}

/// SV-26: the word screens must SHARE the fold. Each of these used to replay
/// the user's entire history independently — opening Review then Stats folded
/// the log four or five times.
#[tokio::test]
async fn the_word_endpoints_share_one_fold() {
    let (app, state) = app_with_state();
    let batch = serde_json::json!({
        "encounters": [
            {"id":"s1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 1000,
                "createdAtMs": T0 + 1000},
            {"id":"s2",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 2000,
                "createdAtMs": T0 + 2000}
        ],
        "actions": []
    });
    send(&app, post("/v2/events", batch)).await;

    // Prime once, then hit every migrated endpoint.
    send(&app, get("/v2/words/es/report")).await;
    let baseline = state.deck_cache.full_folds("leon", "es");

    for uri in [
        "/v2/words/es/report",
        "/v2/words/es/buckets",
        "/v2/words/es/list",
        "/v2/words/es/proficiency",
    ] {
        let (status, body) = send(&app, get(uri)).await;
        assert_eq!(status, StatusCode::OK, "{uri} → {body}");
    }
    send(&app, gloss_line("Una nube gris.", &["nube"])).await;

    assert_eq!(
        state.deck_cache.full_folds("leon", "es"),
        baseline,
        "every word screen must read the shared fold, not replay the history"
    );
}

/// The migration must not CHANGE any answer — `report_from_aggs` and
/// `buckets_from_aggs` are extractions, and `report_over`/`buckets_over` now
/// delegate to them, so the two paths have to agree exactly.
#[tokio::test]
async fn the_cached_projections_match_the_uncached_ones() {
    let (app, _) = app_with_state();
    let batch = serde_json::json!({
        "encounters": [
            {"id":"m1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 1000,
                "createdAtMs": T0 + 1000},
            {"id":"m2",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 2000,
                "createdAtMs": T0 + 2000},
            {"id":"m3",
                "lang":"es",
                "surface":"pañuelo",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs": T0 + 3000,
                "createdAtMs": T0 + 3000}
        ],
        "actions": [{"id":"m4",
            "kind":"flagged",
            "lang":"es",
            "lemma":"llevar",
            "pos":null,
            "source":null,
            "intervalDays":null,
            "occurredAtMs": T0 + 4000,
            "createdAtMs": T0 + 4000}]
    });
    send(&app, post("/v2/events", batch.clone())).await;
    let (_, cached_report) = send(&app, get("/v2/words/es/report")).await;
    let (_, cached_buckets) = send(&app, get("/v2/words/es/buckets")).await;

    // A second instance that has never folded: same store contents, cold cache.
    let fresh = app_with_state().0;
    send(&fresh, post("/v2/events", batch)).await;
    let (_, fresh_report) = send(&fresh, get("/v2/words/es/report")).await;
    let (_, fresh_buckets) = send(&fresh, get("/v2/words/es/buckets")).await;

    assert_eq!(
        cached_report, fresh_report,
        "report must be unchanged by the cache"
    );
    assert_eq!(
        cached_buckets, fresh_buckets,
        "buckets must be unchanged by the cache"
    );
}
