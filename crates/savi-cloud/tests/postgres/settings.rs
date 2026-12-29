use super::fixtures::connect;
use super::*;

/// SV-16 Part B: settings decompose into typed scalar rows and reassemble on
/// read, with atomic top-key-level LWW — all through the real Postgres SQL.
#[tokio::test]
async fn settings_decompose_roundtrip_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres settings test");
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let v = serde_json::json!({ "enabled": true,
         "vaultPath": "Learning/Savi",
         "vaultFolderId": null });

    let row = store
        .put_setting(&user, "audioSync", v.clone(), 1000)
        .await
        .unwrap();
    assert_eq!(row.value, v, "put returns the reassembled object");
    assert_eq!(row.version, 1);
    assert_eq!(row.updated_at_ms, 1000);

    // GET reassembles the identical object from the leaf rows.
    let all = store.settings(&user).await.unwrap();
    assert_eq!(all["audioSync"].value, v);

    // A stale write is rejected atomically — returns the winner, no version
    // bump.
    let stale = store
        .put_setting(
            &user,
            "audioSync",
            serde_json::json!({ "enabled": false }),
            500,
        )
        .await
        .unwrap();
    assert_eq!(stale.value, v, "stale write must not apply");
    assert_eq!(stale.version, 1);

    // A newer write that drops a field removes that leaf; version bumps.
    let v2 = serde_json::json!({ "enabled": false });
    let row2 = store
        .put_setting(&user, "audioSync", v2.clone(), 2000)
        .await
        .unwrap();
    assert_eq!(row2.value, v2);
    assert_eq!(row2.version, 2);
    assert_eq!(store.settings(&user).await.unwrap()["audioSync"].value, v2);
}

/// Resume points: the LWW rule lives in the upsert's conflict `WHERE`, so it
/// has to be exercised against the real SQL, not just the in-memory store.
#[tokio::test]
async fn playback_position_lww_on_real_postgres() {
    use savi_cloud::store::PlaybackPositionRow;

    let Some(store) = connect().await else {
        eprintln!(
            "DATABASE_URL unset — skipping Postgres playback-position test"
        );
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let key =
        "3b0e1a1f6d3cc2c5f4c1bb0e3ea3d1f9d3f9d2a7c3d4e5f60718293a4b5c6d7e";
    assert_eq!(store.playback_position(&user, key).await.unwrap(), None);

    let first = PlaybackPositionRow {
        position_ms: 90_000,
        duration_ms: Some(600_000),
        updated_at_ms: 2000,
    };
    assert_eq!(
        store
            .put_playback_position(&user, key, first.clone())
            .await
            .unwrap(),
        first
    );

    // A stale write is ignored and the winner comes back.
    let stale = PlaybackPositionRow {
        position_ms: 1000,
        duration_ms: None,
        updated_at_ms: 1000,
    };
    assert_eq!(
        store
            .put_playback_position(&user, key, stale)
            .await
            .unwrap(),
        first
    );

    // A tie accepts.
    let tie = PlaybackPositionRow {
        position_ms: 95_000,
        duration_ms: None,
        updated_at_ms: 2000,
    };
    assert_eq!(
        store
            .put_playback_position(&user, key, tie.clone())
            .await
            .unwrap(),
        tie
    );
    assert_eq!(
        store.playback_position(&user, key).await.unwrap(),
        Some(tie)
    );
}
