use super::fixtures::{
    get_split, post_json, post_json_split, provision_owner, send, test_env,
};
use super::sync_fixtures::seed_owned_sync_capture;
use super::*;

#[test]
fn sync_provenance_vacant_restore_reserves_capture_destination() {
    let env = test_env();
    let library = &env.state.config.library_dir;
    let id = "Show/Ep";
    with_recording_writer(library, id, Some("bob"), |store| {
        assert!(store.is_none());
        assert!(episode_store::library_id_lock(library, id)
            .held_by_current_thread());
        let restored = library.join("Show/Ep.m4a");
        std::fs::create_dir_all(restored.parent().unwrap()).unwrap();
        std::fs::write(restored, b"restored bytes").unwrap();
        Ok(())
    })
    .unwrap();
    let capture = episode_store::EpisodeStore::open_or_create(
        library,
        "new-capture",
        "new-capture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    assert_eq!(capture.library_id(), "Show/Ep (2)");
    assert_eq!(
        std::fs::read(library.join("Show/Ep.m4a")).unwrap(),
        b"restored bytes"
    );
}

#[tokio::test]
async fn sync_provenance_live_capture_rejects_foreign_split_writes() {
    let env = test_env();
    let base = &env.state.config.cloud_url;
    env.state.outbox.bind(base, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    let start = send(
        &env,
        post_json_split(
            "/v2/capture/start",
            &alice,
            serde_json::json!({
                "episodeId": "writer-scope-fixture",
                "audio": false,
            }),
        ),
    )
    .await;
    assert_eq!(start.0, StatusCode::OK);
    let id = start.1["captureId"].as_str().unwrap();
    let track = |jwt, text| {
        post_json_split(
            "/v2/capture/subtitles",
            jwt,
            serde_json::json!({
                "captureId": id, "content": text, "format": "srt",
            }),
        )
    };
    assert_eq!(
        send(&env, track(&alice, "original")).await.0,
        StatusCode::OK
    );

    let refreshed = auth_jwt::test_keys::renewed_token("alice");
    assert_ne!(refreshed, alice);
    assert_eq!(
        send(&env, track(&refreshed, "refreshed")).await.0,
        StatusCode::OK
    );

    let bob = auth_jwt::test_keys::token("bob");
    assert_eq!(
        send(&env, track(&bob, "foreign")).await.0,
        StatusCode::CONFLICT
    );
    env.state.outbox.bind(base, "bob");
    provision_owner(&env, "bob").await;
    assert_eq!(
        send(&env, track(&bob, "foreign verified")).await.0,
        StatusCode::CONFLICT
    );
    let mut chunk = get_split(
        &format!("/v2/capture/chunk?captureId={id}&segmentId=s1"),
        &bob,
    );
    *chunk.method_mut() = Method::POST;
    *chunk.body_mut() = Body::from("synthetic duplicate");
    assert_eq!(send(&env, chunk).await.0, StatusCode::CONFLICT);

    env.state.outbox.bind(base, "alice");
    provision_owner(&env, "alice").await;
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let kept = manager.take(id).unwrap();
    assert_eq!(kept.subtitles.unwrap().0, "refreshed");
    assert!(kept.segments.is_empty());
    assert_eq!(kept.sync_owner, env.state.outbox.producer("alice").0);
}

#[tokio::test]
async fn sync_provenance_offline_live_write_cannot_inherit_capture_owner() {
    let env = test_env();
    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    let start = send(
        &env,
        post_json_split(
            "/v2/capture/start",
            &alice,
            serde_json::json!({
                "episodeId": "offline-scope-fixture",
                "requirePlaybackGeneration": true,
                "audio": false,
            }),
        ),
    )
    .await;
    assert_eq!(start.0, StatusCode::OK);
    let id = start.1["captureId"].as_str().unwrap();
    let generation = start.1["playbackGeneration"].as_str().unwrap();
    let manager =
        capture::CaptureManager::global(&env.state.config.library_dir);
    let manifest = manager.root().join(id).join("manifest.json");
    let owner_before = std::fs::read(&manifest).unwrap();
    let stale = post_json(
        "/v2/capture/subtitles",
        serde_json::json!({
            "captureId": id, "content": "stale offline write", "format": "srt",
        }),
    );
    assert_eq!(send(&env, stale).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&manifest).unwrap(), owner_before);

    for req in [
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": id, "playbackGeneration": generation,
                "content": "kept locally", "format": "srt",
            }),
        ),
        post_json_split(
            "/v2/capture/subtitles",
            &alice,
            serde_json::json!({
                "captureId": id,
                "playbackGeneration": generation,
                "content": "still kept locally",
                "format": "srt",
            }),
        ),
    ] {
        assert_eq!(send(&env, req).await.0, StatusCode::OK);
    }
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(manifest).unwrap()).unwrap();
    assert!(manifest["syncOwner"].is_null());
    let kept = manager.take(id).unwrap();
    assert_eq!(kept.subtitles.unwrap().0, "still kept locally");
    assert!(kept.sync_owner.is_none());
}

#[tokio::test]
async fn sync_provenance_offline_transcript_finishes_separately() {
    let env = test_env();
    let (_, captured_subtitles) = seed_owned_sync_capture(&env).await;
    let start = send(
        &env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({"episodeId": "fixture", "audio": false}),
        ),
    )
    .await;
    assert_eq!(start.0, StatusCode::OK);
    let id = start.1["captureId"].as_str().unwrap();
    let track = "1
00:00:00,000 --> 00:00:01,000
kept offline
";
    assert_eq!(
        send(
            &env,
            post_json(
                "/v2/capture/subtitles",
                serde_json::json!({
                    "captureId": id, "content": track, "format": "srt",
                })
            )
        )
        .await
        .0,
        StatusCode::OK
    );
    let finish = send(
        &env,
        post_json("/v2/capture/finish", serde_json::json!({"captureId": id})),
    )
    .await;
    assert_eq!(finish.0, StatusCode::OK);
    assert_eq!(finish.1["transcriptOnly"], true);
    let local = std::path::PathBuf::from(
        finish.1["localTranscriptPath"].as_str().unwrap(),
    );
    assert!(local
        .starts_with(env.state.config.library_dir.join(".local-transcripts")));
    assert_eq!(std::fs::read_to_string(local).unwrap(), track);
    assert_eq!(
        std::fs::read_to_string(captured_subtitles).unwrap(),
        "original"
    );
}

#[test]
fn sync_provenance_new_capture_does_not_adopt_restored_files() {
    let env = test_env();
    let library = &env.state.config.library_dir;
    let existing = library.join("Show/Ep.recap.m4a");
    std::fs::create_dir_all(existing.parent().unwrap()).unwrap();
    std::fs::write(&existing, b"previous recording").unwrap();
    let store = episode_store::EpisodeStore::open_or_create(
        library,
        "fixture",
        "fixture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    assert_ne!(store.library_id(), "Show/Ep");
    assert_eq!(std::fs::read(existing).unwrap(), b"previous recording");
}

#[tokio::test]
async fn sync_provenance_restore_rejects_foreign_overwrite() {
    let env = test_env();
    let (id, _) = seed_owned_sync_capture(&env).await;
    let audio = env.state.audio_path(&id);
    let sidecar = std::fs::read_to_string(env.state.sidecar_path(&id)).unwrap();
    let uri = format!("/v2/episodes/{}/restore", id.replace('/', "%2F"));
    let payload = serde_json::json!({
        "audioBase64": "bmV3LWF1ZGlv",
        "sidecarJson": sidecar,
    });

    env.state.outbox.bind(&env.state.config.cloud_url, "bob");
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    let foreign =
        send(&env, post_json_split(&uri, &bob, payload.clone())).await;
    assert_eq!(foreign.0, StatusCode::CONFLICT);
    assert_eq!(
        foreign.1["error"],
        "This local recording belongs to another sync account"
    );
    assert_eq!(std::fs::read(&audio).unwrap(), b"original");

    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    // The owner passes the account check, but restores must never
    // replace a live take store, even for its verified owner.
    let owned =
        send(&env, post_json_split(&uri, &alice, payload.clone())).await;
    assert_eq!(owned.0, StatusCode::CONFLICT);
    assert_eq!(owned.1["error"], "restore would replace a local take store");
    assert_eq!(std::fs::read(&audio).unwrap(), b"original");

    let vacant = "/v2/episodes/Recovered/restore";
    let restored = send(&env, post_json_split(vacant, &alice, payload)).await;
    assert_eq!(restored.0, StatusCode::OK, "{}", restored.1);
    assert_eq!(
        std::fs::read(env.state.audio_path("Recovered")).unwrap(),
        b"new-audio"
    );
}

#[tokio::test]
async fn sync_provenance_transcript_rejects_foreign_overwrite() {
    let env = test_env();
    let (_, subtitles) = seed_owned_sync_capture(&env).await;
    let payload = serde_json::json!({
        "episodeId": "fixture",
        "content": "updated",
        "format": "srt",
    });
    let uri = "/v2/episode/transcript";
    env.state.outbox.bind(&env.state.config.cloud_url, "bob");
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    assert_eq!(
        send(&env, post_json_split(uri, &bob, payload.clone()))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(std::fs::read_to_string(&subtitles).unwrap(), "original");

    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    assert_eq!(
        send(&env, post_json_split(uri, &alice, payload)).await.0,
        StatusCode::OK
    );
    assert_eq!(std::fs::read_to_string(&subtitles).unwrap(), "updated");
}
