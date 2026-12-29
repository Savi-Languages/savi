use super::fixtures::{delete_req, get, post_json, send, test_env};
use super::sync_fixtures::seed_synced_episode;
use super::*;

#[tokio::test]
async fn sync_ack_rechecks_a_finish_claimed_after_verification() {
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "late_finish",
        "late_finish",
        "FinishShow",
        "Ep",
    );
    let uri = "/v2/episodes/FinishShow%2FEp/sync-manifest";
    let (status, manifest) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    let library = env.state.config.library_dir.clone();
    let (claimed, permit) = std::sync::mpsc::channel();
    let result = delete_checked(
        env.state.clone(),
        id.clone(),
        false,
        None,
        None,
        Some(serde_json::from_value(manifest).unwrap()),
        move || {
            let manager = capture::CaptureManager::global(&library);
            let capture_id = manager
                .start(
                    "late_finish".into(),
                    None,
                    None,
                    None,
                    None,
                    Some(false),
                    None,
                )
                .unwrap();
            assert_eq!(capture_id, "late_finish");
            let request = capture::FinishRequest::Client(None);
            let (_, pending) = manager
                .take_for_finish(&capture_id, request, || {})
                .unwrap()
                .expect("the active session must be claimed");
            assert!(!manager.is_active(&capture_id));
            claimed.send(pending).unwrap();
        },
    )
    .await;
    assert_eq!(
        result.err().expect("capture must block reclaim").status,
        StatusCode::CONFLICT
    );

    let store = env.state.config.library_dir.join(".episodes/late_finish");
    assert!(store.join("takes/take-0001/take.json").is_file());
    assert!(store.join("takes/take-0002/take.json").is_file());
    assert!(store.join("subtitles.srt").is_file());
    assert!(env.state.audio_path(&id).is_file());
    assert!(env.state.sidecar_path(&id).is_file());
    assert!(env.state.recap_audio_path(&id).is_file());
    drop(permit.recv().unwrap());

    let (status, current) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(current["capturing"], false);
    let mut ack = post_json(uri, current);
    *ack.method_mut() = axum::http::Method::DELETE;
    assert_eq!(send(&env, ack).await.0, StatusCode::OK);
    assert!(!store.exists());
}

#[tokio::test]
async fn sync_ack_preserves_takes_if_a_record_is_unreadable() {
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "broken_take",
        "broken_take",
        "TakeShow",
        "Ep",
    );
    let uri = "/v2/episodes/TakeShow%2FEp/sync-manifest";
    let (status, manifest) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    let store = env.state.config.library_dir.join(".episodes/broken_take");
    let enabled = store.join("takes/take-0001/take.json");
    let disabled = store.join("takes/take-0002/take.json");
    let mut record: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&disabled).unwrap()).unwrap();
    record["enabled"] = false.into();
    std::fs::write(&disabled, record.to_string()).unwrap();
    std::fs::write(&enabled, "{unreadable").unwrap();

    let mut ack = post_json(uri, manifest);
    *ack.method_mut() = axum::http::Method::DELETE;
    assert_eq!(send(&env, ack).await.0, StatusCode::CONFLICT);
    assert!(store.join("takes/take-0001/take.m4a").is_file());
    assert!(store.join("takes/take-0002/take.m4a").is_file());
    assert!(env.state.audio_path(&id).is_file());
}

#[tokio::test]
async fn sync_ack_rejects_a_rebuild_and_accepts_the_current_files() {
    let env = test_env();
    let id = seed_synced_episode(&env, "netflix:sync", "cap", "Show", "Ep");
    let uri = "/v2/episodes/Show%2FEp/sync-manifest";
    let ack = |body| {
        let mut req = post_json(uri, body);
        *req.method_mut() = axum::http::Method::DELETE;
        req
    };
    let (status, old) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    let audio = env.state.audio_path(&id);
    let pending = episode_store::store_lock("cap").register_finish();
    let (_, during_finish) = send(&env, get(uri)).await;
    assert_eq!(during_finish["capturing"], true);
    assert_eq!(send(&env, ack(old.clone())).await.0, StatusCode::CONFLICT);
    assert!(audio.exists());
    drop(pending);

    let store_dir = env.state.config.library_dir.join(".episodes/cap");
    let subtitles = store_dir.join("subtitles.srt");
    std::fs::write(&subtitles, b"rebuilt subtitles").unwrap();
    assert_eq!(send(&env, ack(old)).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&subtitles).unwrap(), b"rebuilt subtitles");
    assert!(audio.exists());

    let (_, current) = send(&env, get(uri)).await;
    let secondary = store_dir.join("subtitles.vtt");
    std::fs::write(&secondary, b"a different full track").unwrap();
    assert_eq!(
        send(&env, ack(current.clone())).await.0,
        StatusCode::CONFLICT
    );
    assert!(audio.exists());
    assert!(subtitles.exists());
    assert!(secondary.exists());
    assert_eq!(
        send(&env, delete_req("/v2/episodes/Show%2FEp")).await.0,
        StatusCode::CONFLICT
    );

    std::fs::remove_file(secondary).unwrap();
    std::fs::write(&audio, b"rebuilt").unwrap();
    assert_eq!(send(&env, ack(current)).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&audio).unwrap(), b"rebuilt");
    let (_, current) = send(&env, get(uri)).await;
    assert_eq!(send(&env, ack(current)).await.0, StatusCode::OK);
    assert!(!audio.exists());
}

/// A fully-enabled multi-take store IS reclaimed by the sync ack (0.44.8).
///
/// The deliverable in Drive is rebuilt from the enabled takes, so it already
/// holds everything audible; what reclaiming costs is the ability to re-cut
/// later. Refusing instead meant NOTHING was ever reclaimed — every episode in
/// a real library had drifted past one take, so 500 MB of stores sat forever
/// beside a fully-synced cloud copy.
///
/// A later re-watch is not stranded: the sync loop imports the cloud
/// deliverable back as a take before uploading, so coverage still only expands.
#[tokio::test]
async fn the_sync_ack_reclaims_a_fully_enabled_multi_take_store() {
    let env = test_env();
    let _ = seed_synced_episode(
        &env,
        "netflix:keep-ep",
        "keep_cap",
        "KeepShow",
        "Ep1",
    );

    let (status, body) =
        send(&env, delete_req("/v2/episodes/KeepShow%2FEp1")).await;
    assert_eq!(status, StatusCode::OK, "sync ack should reclaim: {body}");

    let lib = env.state.config.library_dir.clone();
    assert!(
        !lib.join(".episodes/keep_cap").exists(),
        "the take store is reclaimed"
    );
    assert!(
        !lib.join("KeepShow/Ep1.m4a").exists(),
        "and so is the deliverable"
    );
}

/// A DISABLED take still blocks the sync ack.
///
/// It is a decision recorded nowhere else: the deliverable is precisely the
/// version without that take, so the cloud copy cannot say what was excluded,
/// nor let the user put it back. This is the case 0.32.1 was really protecting.
#[tokio::test]
async fn a_disabled_take_still_survives_the_sync_ack() {
    let env = test_env();
    let _ = seed_synced_episode(
        &env,
        "netflix:off-ep",
        "off_cap",
        "OffShow",
        "Ep1",
    );

    // Flip the flag on disk rather than through `takes/select`: that route
    // rebuilds the deliverable with ffmpeg, and this fixture's "audio" is a
    // few literal bytes. The guard under test reads the stored flag.
    let take_json = env
        .state
        .config
        .library_dir
        .join(".episodes/off_cap/takes/take-0001/take.json");
    let mut record: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&take_json).unwrap())
            .unwrap();
    record["enabled"] = serde_json::Value::Bool(false);
    std::fs::write(&take_json, serde_json::to_string_pretty(&record).unwrap())
        .unwrap();

    let (status, body) =
        send(&env, delete_req("/v2/episodes/OffShow%2FEp1")).await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "sync ack must be refused: {body}"
    );
    assert!(
        body["error"]
            .as_str()
            .unwrap_or_default()
            .contains("disabled take"),
        "the reason must be legible to the client: {body}"
    );

    // Nothing was removed — a refusal that half-deleted would be worse than
    // either outcome — and the takes API still works.
    let lib = env.state.config.library_dir.clone();
    assert!(
        lib.join(".episodes/off_cap").exists(),
        "the take store must remain"
    );
    assert!(
        lib.join("OffShow/Ep1.m4a").exists(),
        "the deliverable must remain"
    );
    let (status, _) = send(&env, get("/v2/episodes/OffShow%2FEp1/takes")).await;
    assert_eq!(status, StatusCode::OK);
}
