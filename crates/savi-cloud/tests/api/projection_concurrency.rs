use super::fixtures::{app, app_sharing, app_with_state, get, post, send};
use super::*;

/// A client that gives up mid-fold must not take the fold down with it.
///
/// The extension aborts a gloss fetch at 8s (`FETCH_TIMEOUT_MS`). The fold used
/// to run inline in the request future, so that abort dropped the handler
/// before `deck_cache.put` ever ran — and the next subtitle line restarted the
/// same ~20s fold and died the same way, so a cold cache could never be warmed.
/// Measured on the founder's machine: 21.88s cold, 1.86s warm, and 110s of
/// unbroken failures with no recovery.
#[tokio::test]
async fn an_abandoned_request_still_publishes_its_fold() {
    let store = Arc::new(InMemoryStore::default());
    let (app, state) = app_sharing(store.clone());
    let now = savi_core::event::now_ms();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"warm-1",
                        "lang":"es",
                        "surface":"perro",
                        "reading":null,
                        "pos":null,
                    "source":null,"occurredAtMs": now, "createdAtMs": now
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    assert!(
        state.deck_cache.get_stale("leon", "es").is_none(),
        "precondition: nothing folded yet, or this test proves nothing"
    );

    // Make the fold slow enough that we can cut the client off DURING it.
    store.set_stream_delay(std::time::Duration::from_millis(300));

    let racing = app.clone();
    let handle = tokio::spawn(async move {
        racing.oneshot(get("/v2/words/es/report")).await
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    handle.abort(); // the client hung up

    assert!(
        state.deck_cache.get_stale("leon", "es").is_none(),
        "the abort must land mid-fold — if the fold already finished this \
             proves nothing"
    );

    let mut warmed = false;
    for _ in 0..200 {
        if state.deck_cache.get_stale("leon", "es").is_some() {
            warmed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(
        warmed,
        "an abandoned request must still leave a published fold behind"
    );
}

/// A panic inside the detached fold must reach the caller as a 500 rather than
/// hanging the request forever. `JoinError` is the only new failure mode the
/// spawn introduces — inline, a panic unwound through the handler; detached, it
/// lands in the JoinHandle and has to be translated back.
#[tokio::test]
async fn a_panicking_fold_surfaces_as_an_error_instead_of_hanging() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _state) = app_sharing(store.clone());
    store.set_panic_on_streams(true);

    let (status, _body) = send(&app, get("/v2/words/es/report")).await;

    assert_eq!(
        status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "a panicking fold must answer 500, not hang or resolve to a bogus \
             projection"
    );
}

/// The warm endpoint exists so the FIRST subtitle line doesn't pay for the
/// fold. `cached` is what makes "did the cold start actually get fixed?"
/// answerable by looking rather than guessing.
#[tokio::test]
async fn warm_folds_once_and_reports_whether_it_was_already_warm() {
    let (app, _state) = app_with_state();
    let now = savi_core::event::now_ms();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"warm-2",
                        "lang":"es",
                        "surface":"perro",
                        "reading":null,
                        "pos":null,
                    "source":null,"occurredAtMs": now, "createdAtMs": now
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, cold) =
        send(&app, post("/v2/words/es/warm", serde_json::json!({}))).await;
    assert_eq!(status, StatusCode::OK, "body: {cold}");
    assert_eq!(cold["ok"], true);
    assert_eq!(
        cold["cached"], false,
        "a cold slot must report cached=false: {cold}"
    );
    assert!(
        cold["lemmas"].as_i64().unwrap() >= 1,
        "it folded something: {cold}"
    );
    assert!(cold["foldedAtMs"].as_i64().unwrap() > 0, "stamped: {cold}");

    let (status, warm) =
        send(&app, post("/v2/words/es/warm", serde_json::json!({}))).await;
    assert_eq!(status, StatusCode::OK, "body: {warm}");
    assert_eq!(
        warm["cached"], true,
        "the second call must find it warm: {warm}"
    );
}
