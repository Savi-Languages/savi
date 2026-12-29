use super::distribution_gains::gain_at;
use super::fixtures::{
    app, app_sharing, app_with_state, get, get_as, post, send,
};
use super::*;

/// The Words tab's cost, and what SV-26's fold cache never covered.
///
/// `deck_cache` caches the FOLD; the distribution's gains row is four bucket
/// maps at PAST cutoffs, which current state cannot answer — so it refetched
/// the user's entire event log on EVERY request. Two of them per tab open
/// (`<React.StrictMode>` mounts `CoverageBands` twice), 41,333 events each,
/// 22.8s and 27.4s on the founder's link.
///
/// Asserted on the BUILD COUNT, not the response bodies: a correct uncached
/// implementation returns identical bodies, so comparing them proves nothing.
#[tokio::test]
async fn repeating_a_distribution_request_reuses_the_first_build() {
    let (app, state) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let seed = serde_json::json!({
        "encounters": [{
            "id":"c1",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
            "occurredAtMs": now - 10 * DAY, "createdAtMs": now - 10 * DAY
        }]
    });
    let (status, body) = send(&app, post("/v2/events", seed)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let uri = format!("/v2/words/es/distribution?gainsFrom={}", now - 7 * DAY);
    let (_, first) = send(&app, get(&uri)).await;
    let (_, second) = send(&app, get(&uri)).await;

    assert_eq!(first, second, "the same request must answer the same thing");
    assert_eq!(
        state.distribution_builds("leon", "es"),
        1,
        "the second request must reuse the first build, not repeat it"
    );
}

/// …but the cache must never outlive the fold underneath it. It is stamped
/// with `(folded_through_seq, folded_rows)`, so an ingest that moves either
/// one is a MISS — no TTL, no window in which the Words tab shows numbers the
/// word list disagrees with.
#[tokio::test]
async fn an_ingest_invalidates_the_cached_distribution() {
    let (app, state) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();
    let uri = format!("/v2/words/es/distribution?gainsFrom={}", now - 7 * DAY);

    let (_, before) = send(&app, get(&uri)).await;
    assert_eq!(before["summary"]["tracked"], 0);

    let (status, _) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"c2",
                        "lang":"es",
                        "surface":"nube",
                        "reading":null,
                        "pos":null,
                    "source":null,
                        "occurredAtMs": now - DAY,
                     "createdAtMs": now - DAY
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, after) = send(&app, get(&uri)).await;
    assert_eq!(
        after["summary"]["tracked"], 1,
        "a cached response must not outlive its fold"
    );
    assert_eq!(
        state.distribution_builds("leon", "es"),
        2,
        "the new fold forces a rebuild"
    );
}

/// Different cutoffs are different questions. Caching on `(user, lang)` alone
/// would answer a 90-day request with a 7-day row.
#[tokio::test]
async fn different_gain_cutoffs_are_cached_separately() {
    let (app, _) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let seed = serde_json::json!({
        "encounters": [{
            "id":"c3",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
            "occurredAtMs": now - 10 * DAY, "createdAtMs": now - 10 * DAY
        }]
    });
    send(&app, post("/v2/events", seed)).await;

    let (_, week) = send(
        &app,
        get(&format!(
            "/v2/words/es/distribution?gainsFrom={}",
            now - 7 * DAY
        )),
    )
    .await;
    let (_, quarter) = send(
        &app,
        get(&format!(
            "/v2/words/es/distribution?gainsFrom={}",
            now - 90 * DAY
        )),
    )
    .await;

    assert_eq!(
        gain_at(&week["summary"], now - 7 * DAY),
        (0, 0, 0),
        "met 10 days ago"
    );
    assert_eq!(
        gain_at(&quarter["summary"], now - 90 * DAY),
        (0, 0, 1),
        "inside 90 days"
    );
}

/// The gains row no longer replays the log — it reads WHEN each lemma entered
/// its bucket, recorded during the fold (SV-26). That makes the delta path's
/// ordering guard load-bearing for ACTIONS, which it never was before: a
/// backdated `marked_known` folded in last moves no maximum, so it records no
/// transition and the word keeps the wrong entry instant.
///
/// A device that was offline pushes exactly such a batch.
#[tokio::test]
async fn a_backdated_action_forces_a_rebuild_rather_than_a_misdated_entry() {
    let (app, state) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    // Marked known 10 days ago, ingested and folded.
    let recent = serde_json::json!({
        "actions": [{
            "id":"mk-recent",
                "kind":"marked_known",
                "lang":"es",
                "lemma":"perro",
                "pos":null,
            "source":null,"intervalDays":null,
            "occurredAtMs": now - 10 * DAY, "createdAtMs": now - 10 * DAY
        }]
    });
    let (status, body) = send(&app, post("/v2/events", recent)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    let uri = |from: i64| format!("/v2/words/es/distribution?gainsFrom={from}");
    let (_, fresh) = send(&app, get(&uri(now - 30 * DAY))).await;
    assert_eq!(
        gain_at(&fresh["summary"], now - 30 * DAY),
        (1, 0, 0),
        "marked 10 days ago"
    );
    let folds_before = state.deck_cache.full_folds("leon", "es");

    // Now a device that was offline pushes the SAME word marked known 200 days
    // ago — backdated well behind everything already folded.
    let backdated = serde_json::json!({
        "actions": [{
            "id":"mk-old",
                "kind":"marked_known",
                "lang":"es",
                "lemma":"perro",
                "pos":null,
            "source":null,"intervalDays":null,
            "occurredAtMs": now - 200 * DAY, "createdAtMs": now
        }]
    });
    let (status, _) = send(&app, post("/v2/events", backdated)).await;
    assert_eq!(status, StatusCode::OK);

    let (_, after) = send(&app, get(&uri(now - 30 * DAY))).await;
    assert!(
        state.deck_cache.full_folds("leon", "es") > folds_before,
        "a backdated action must force a full re-fold, not a delta"
    );
    assert_eq!(
        gain_at(&after["summary"], now - 30 * DAY),
        (0, 0, 0),
        "the true history has it known for 200 days — no gain inside 30"
    );
}

/// A stale-but-unchanged fold must be revalidated WITHOUT fetching events.
///
/// The warm read is the commonest read: the 60-second TTL lapses far more often
/// than the log moves, and an ingest in ANY language marks every language dirty
/// (invalidation is per-user, because a batch may span languages). Both land
/// here. Answering "has anything changed?" used to mean calling `streams_since`
/// — every new event plus a three-table `COUNT(*)`, five sequential round trips
/// to discover nothing had happened, ~1.9s of pure latency on a 299ms link.
///
/// Asserted on store calls, not on the body: a correct implementation that
/// fetched everything returns exactly the same JSON.
#[tokio::test]
async fn revalidating_an_unchanged_fold_fetches_no_events() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _) = app_sharing(store.clone());
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"w1",
                        "lang":"es",
                        "surface":"perro",
                        "reading":null,
                        "pos":null,
                    "source":null,
                        "occurredAtMs": now - DAY,
                     "createdAtMs": now - DAY
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    send(&app, get("/v2/words/es/report")).await; // folds
    let fetches = store.streams_since_calls();
    assert!(
        fetches > 0,
        "the first fold must have fetched — else this proves nothing"
    );

    // A JAPANESE ingest. It stores rows, so it invalidates this user — every
    // language — but nothing about `es` has changed.
    let (status, _) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"w2",
                        "lang":"ja",
                        "surface":"猫",
                        "reading":null,
                        "pos":null,
                    "source":null,"occurredAtMs": now, "createdAtMs": now
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, after) = send(&app, get("/v2/words/es/report")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        store.streams_since_calls(),
        fetches,
        "an unchanged log must be revalidated by the watermark probe alone"
    );
    assert_eq!(
        after["wordBox"].as_array().map(Vec::len),
        Some(0),
        "and still answer correctly"
    );
    assert_eq!(
        after["new"].as_array().map(Vec::len),
        Some(1),
        "perro is still there: {after}"
    );
}

/// …but a log that HAS moved must still be fetched. The probe is an
/// optimisation for the unchanged case, never a reason to serve a stale fold.
#[tokio::test]
async fn revalidating_a_changed_fold_still_fetches_the_new_events() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _) = app_sharing(store.clone());
    let now = savi_core::event::now_ms();

    let enc = |id: &str, at: i64| {
        serde_json::json!({
            "encounters": [{
                "id": id,
                     "lang":"es",
                    "surface":"perro",
                    "reading":null,
                    "pos":null,
                "source":null,"occurredAtMs": at, "createdAtMs": at
            }]
        })
    };
    send(&app, post("/v2/events", enc("c1", now - 86_400_000))).await;
    send(&app, get("/v2/words/es/report")).await;
    let fetches = store.streams_since_calls();

    // A SECOND exposure of the same word: perro must move New → WordBox.
    send(&app, post("/v2/events", enc("c2", now))).await;
    let (_, after) = send(&app, get("/v2/words/es/report")).await;

    assert!(
        store.streams_since_calls() > fetches,
        "new events must actually be fetched"
    );
    assert_eq!(after["new"].as_array().map(Vec::len), Some(0), "{after}");
    assert_eq!(
        after["wordBox"].as_array().map(Vec::len),
        Some(1),
        "{after}"
    );
}

/// One user's cached response must never be served to another.
#[tokio::test]
async fn the_distribution_cache_is_per_user() {
    let (app, _) = app_with_state();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();
    let uri = format!("/v2/words/es/distribution?gainsFrom={}", now - 7 * DAY);

    // `dev-user` meets a word; `other-user` has met nothing.
    send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"c4",
                        "lang":"es",
                        "surface":"perro",
                        "reading":null,
                        "pos":null,
                    "source":null,
                        "occurredAtMs": now - DAY,
                     "createdAtMs": now - DAY
                }]
            }),
        ),
    )
    .await;

    let (_, mine) = send(&app, get(&uri)).await;
    assert_eq!(mine["summary"]["tracked"], 1);

    let (_, theirs) = send(&app, get_as(&uri, "other-user")).await;
    assert_eq!(
        theirs["summary"]["tracked"], 0,
        "another user's vocabulary is not mine"
    );
}

// ── SV-40: the gloss decision must survive lemmatization ────────────────────
