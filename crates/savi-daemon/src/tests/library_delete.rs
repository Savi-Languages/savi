use super::fixtures::{
    capture_test_env, delete_req, get, post_json, send, test_env, write_sidecar,
};
use super::sync_fixtures::seed_synced_episode;
use super::*;

#[tokio::test]
async fn delete_episode_removes_every_artifact_and_prunes_the_show_dir() {
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "netflix:del-ep",
        "del_cap",
        "DelShow",
        "Ep1",
    );
    let lib = env.state.config.library_dir.clone();

    // `force` = the user asked for this episode to be gone. Without it a
    // multi-take store is protected (see the test below), because the takes
    // exist nowhere else.
    let (status, body) =
        send(&env, delete_req("/v2/episodes/DelShow%2FEp1?force=true")).await;
    assert_eq!(status, StatusCode::OK, "delete: {body}");
    assert_eq!(body["ok"], true);
    let deleted: Vec<&str> = body["deleted"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d.as_str().unwrap())
        .collect();
    assert!(deleted.contains(&"DelShow/Ep1.m4a"), "{body}");
    assert!(deleted.contains(&".episodes/del_cap"), "{body}");

    assert!(!env.state.audio_path(&id).exists());
    assert!(!env.state.sidecar_path(&id).exists());
    assert!(!env.state.recap_audio_path(&id).exists());
    assert!(
        !lib.join(".episodes/del_cap").exists(),
        "take store must be gone"
    );
    assert!(
        !lib.join("DelShow").exists(),
        "emptied show dir must be pruned"
    );

    let (_, listed) = send(&env, get("/v2/episodes")).await;
    assert_eq!(listed["episodes"].as_array().unwrap().len(), 0);

    // Idempotence boundary: a second delete has nothing to act on.
    let (status, _) =
        send(&env, delete_req("/v2/episodes/DelShow%2FEp1")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn delete_episode_rejects_traversal_ids() {
    let env = test_env();
    for id in ["%2E%2E%2Fx", "a%2Fb%2Fc", ".hidden"] {
        let (status, _) =
            send(&env, delete_req(&format!("/v2/episodes/{id}"))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "id: {id}");
    }
}

#[tokio::test]
async fn delete_episode_conflicts_with_an_active_capture() {
    let env = capture_test_env();
    // Open a live capture session, then give the SAME capture id a finished
    // take store + deliverable — i.e. a previously-synced episode being
    // re-watched right now.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({ "episodeId": "netflix:conflict-ep",
                 "show": "NineShow",
                 "title": "Conflict" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "start: {body}");
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let lib = env.state.config.library_dir.clone();
    let src = lib.join("src.m4a");
    std::fs::write(&src, b"take-bytes").unwrap();
    let mut store = episode_store::EpisodeStore::open_or_create(
        &lib,
        "netflix:conflict-ep",
        &capture_id,
        Some("NineShow".into()),
        None,
        Some("Conflict".into()),
        None,
        "srt",
    )
    .unwrap();
    store.add_take(&src, vec![(0, 1000)], 1).unwrap();
    let id = store.library_id().to_string();
    write_sidecar(&env, &id, None, &[(0, "hi", 0, 1000)]);

    let (status, body) =
        send(&env, delete_req("/v2/episodes/NineShow%2FConflict")).await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "must refuse mid-capture: {body}"
    );
    assert!(
        env.state.sidecar_path(&id).exists(),
        "nothing may be deleted on 409"
    );
}

// ── Take import (cloud → local merge) ────────────────────────────────────
