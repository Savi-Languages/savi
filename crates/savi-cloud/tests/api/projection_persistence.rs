use super::fixtures::{app, app_sharing, get, post, send, T0};
use super::gloss::gloss_line;
use super::*;

/// Cold start (SV-26): a fresh process — Cloud Run start, deploy, scale-to-zero
/// — has empty memory. Restoring the persisted fold must give the SAME answers
/// as the warm instance, without replaying the log.
#[tokio::test]
async fn a_cold_start_restores_the_fold_instead_of_replaying_the_log() {
    let store =
        std::sync::Arc::new(savi_cloud::store::InMemoryStore::default());
    let warm = app_sharing(store.clone());

    send(
        &warm.0,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;
    let batch = serde_json::json!({
        "encounters": [{"id":"c1",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1000,
            "createdAtMs": T0 + 1000}],
        "actions": []
    });
    send(&warm.0, post("/v2/events", batch)).await;
    let (_, warm_body) =
        send(&warm.0, gloss_line("Yo no sabía nada.", &["sabía"])).await;

    // Persisting is deliberately OFF the request path (awaiting it made every
    // cold read wait for the whole write), so it is eventually consistent —
    // wait for it to land rather than racing it.
    let mut persisted = false;
    for _ in 0..200 {
        if savi_cloud::store::Store::lemma_state_load(
            store.as_ref(),
            "leon",
            "es",
            savi_cloud::lemma_state::PROJECTION_VERSION,
        )
        .await
        .unwrap()
        .is_some()
        {
            persisted = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(persisted, "the background persist never landed");

    // A NEW instance over the SAME store: empty memory, persisted rows present.
    let cold = app_sharing(store);
    let (status, cold_body) =
        send(&cold.0, gloss_line("Yo no sabía nada.", &["sabía"])).await;

    assert_eq!(status, StatusCode::OK, "body: {cold_body}");
    assert_eq!(
        cold_body["words"][0]["skip"], warm_body["words"][0]["skip"],
        "a restored fold must decide identically\nwarm: {warm_body}\ncold: \
             {cold_body}"
    );
    assert_eq!(
        cold.1.deck_cache.full_folds("leon", "es"),
        0,
        "the cold instance must RESTORE, not replay the history"
    );
}

/// The persisted cursor for `(leon, es)`, once the background persist lands —
/// polled, because persisting is deliberately off the request path.
async fn wait_for_persisted_cursor(
    store: &InMemoryStore,
    changed_from: Option<i64>,
) -> savi_cloud::store::PersistedProjection {
    for _ in 0..200 {
        if let Some(saved) = savi_cloud::store::Store::lemma_state_load(
            store,
            "leon",
            "es",
            savi_cloud::lemma_state::PROJECTION_VERSION,
        )
        .await
        .unwrap()
        {
            if changed_from != Some(saved.folded_rows) {
                return saved;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("the background persist never landed");
}

/// SV-49: a delta CAN persist — the durable cursor must not be able to fall
/// permanently behind. `persist` used to run only on full folds, and a
/// successful restore + delta is exactly what keeps a full fold from ever
/// running again: one production cursor sat at 500 folded rows while the log
/// grew past 40,000, so every cold start re-fetched the whole backlog (~8 MB)
/// as a "delta", forever. A delta at or over `PERSIST_DELTA_ROWS` now
/// re-persists, capping what the next cold start can be asked to re-fetch.
#[tokio::test]
async fn a_large_delta_advances_the_persisted_cursor() {
    let store = Arc::new(InMemoryStore::default());
    let (app, state) = app_sharing(store.clone());

    // A first fold persists the baseline cursor (the full-fold path).
    let seed = serde_json::json!({
        "encounters": [{"id":"seed",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1_000,
            "createdAtMs": T0 + 1_000}],
        "actions": []
    });
    send(&app, post("/v2/events", seed)).await;
    send(&app, get("/v2/words/es/report")).await;
    let baseline = wait_for_persisted_cursor(&store, None).await;
    assert_eq!(baseline.folded_rows, 1);

    // A capture backlog the size of the threshold lands…
    let n = savi_cloud::routes::PERSIST_DELTA_ROWS;
    let encounters: Vec<serde_json::Value> = (0..n)
        .map(|i| {
            serde_json::json!({
                "id": format!("d{i}"), "lang": "es", "surface": "nube",
                "reading": null, "pos": null, "source": null,
                "occurredAtMs": T0 + 2_000 + i, "createdAtMs": T0 + 2_000 + i
            })
        })
        .collect();
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({"encounters": encounters, "actions": []}),
        ),
    )
    .await;

    // …the next read folds it as a DELTA, not a replay…
    let folds_before = state.deck_cache.full_folds("leon", "es");
    send(&app, get("/v2/words/es/report")).await;
    assert_eq!(
        state.deck_cache.full_folds("leon", "es"),
        folds_before,
        "an in-order, complete batch must take the delta path"
    );

    // …and the durable cursor still advances to cover it.
    let saved =
        wait_for_persisted_cursor(&store, Some(baseline.folded_rows)).await;
    assert_eq!(
        saved.folded_rows,
        1 + n,
        "the persisted cursor must cover the whole backlog"
    );
}

/// The flip side of [`a_large_delta_advances_the_persisted_cursor`]: during
/// watching a drain lands every ~30 s, and re-persisting tens of thousands of
/// `lemma_state` rows to move the cursor a handful of events is the churn the
/// full-fold-only rule was protecting against. Small deltas still skip it.
#[tokio::test]
async fn a_small_delta_leaves_the_persisted_cursor_alone() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _) = app_sharing(store.clone());

    let seed = serde_json::json!({
        "encounters": [{"id":"seed",
            "lang":"es",
            "surface":"nube",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 1_000,
            "createdAtMs": T0 + 1_000}],
        "actions": []
    });
    send(&app, post("/v2/events", seed)).await;
    send(&app, get("/v2/words/es/report")).await;
    let baseline = wait_for_persisted_cursor(&store, None).await;

    // One more encounter — a watching drain, not a backlog.
    let drip = serde_json::json!({
        "encounters": [{"id":"drip",
            "lang":"es",
            "surface":"gris",
            "reading":null,
            "pos":null,
            "source":null,
            "occurredAtMs": T0 + 2_000,
            "createdAtMs": T0 + 2_000}],
        "actions": []
    });
    send(&app, post("/v2/events", drip)).await;
    send(&app, get("/v2/words/es/report")).await;

    // Persisting is a background spawn; on the in-memory store it lands in
    // microseconds when it happens at all, so a generous pause makes its
    // absence observable rather than merely unobserved.
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let saved = savi_cloud::store::Store::lemma_state_load(
        store.as_ref(),
        "leon",
        "es",
        savi_cloud::lemma_state::PROJECTION_VERSION,
    )
    .await
    .unwrap()
    .expect("the baseline persist is still there");
    assert_eq!(
        saved.folded_rows, baseline.folded_rows,
        "a one-event delta must not rewrite the persisted projection"
    );
}

/// `projection_version` is what stops a stored fold silently outliving a change
/// to the rules it was folded under (the analyzer, FSRS weights, stopwords).
#[tokio::test]
async fn a_stale_projection_version_is_ignored_rather_than_served() {
    let store = savi_cloud::store::InMemoryStore::default();
    let saved = savi_cloud::store::PersistedProjection {
        rows: Vec::new(),
        folded_through_seq: 42,
        folded_rows: 7,
        max_occurred_at_ms: T0,
    };
    let current = savi_cloud::lemma_state::PROJECTION_VERSION;
    savi_cloud::store::Store::lemma_state_save(
        &store,
        "leon",
        "es",
        &saved,
        current - 1,
    )
    .await
    .unwrap();

    let loaded = savi_cloud::store::Store::lemma_state_load(
        &store, "leon", "es", current,
    )
    .await
    .unwrap();

    assert!(
        loaded.is_none(),
        "a fold stamped with an older rule set must not be served"
    );
}
