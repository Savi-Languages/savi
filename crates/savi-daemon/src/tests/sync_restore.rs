use super::fixtures::{
    delete_req, get, post_json, send, test_env, write_sidecar,
};
use super::sync_fixtures::seed_synced_episode;
use super::*;

#[tokio::test]
async fn a_queued_ack_cannot_delete_a_byte_identical_restore() {
    use base64::Engine as _;
    let env = test_env();
    let id = "Flat/Queued";
    write_sidecar(&env, id, Some("ja"), &[(0, "hi", 0, 1000)]);
    let audio_path = env.state.audio_path(id);
    let sidecar_path = env.state.sidecar_path(id);
    std::fs::write(&audio_path, b"same audio").unwrap();
    let uri = "/v2/episodes/Flat%2FQueued/sync-manifest";
    let restore = "/v2/episodes/Flat%2FQueued/restore";
    let (status, old) = send(&env, get(uri)).await;
    assert_eq!(status, StatusCode::OK);
    let ack = |body| {
        let mut request = post_json(uri, body);
        *request.method_mut() = axum::http::Method::DELETE;
        request
    };
    let queued = ack(old.clone());
    let b64 = base64::engine::general_purpose::STANDARD;
    let body = serde_json::json!({
        "audioBase64": b64.encode(b"same audio"),
        "sidecarJson": std::fs::read_to_string(&sidecar_path).unwrap(),
    });

    assert_eq!(
        send(&env, post_json(restore, body.clone())).await.0,
        StatusCode::OK
    );
    let (status, listed) = send(&env, get("/v2/episodes")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(listed["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["id"] == id));
    assert_eq!(send(&env, queued).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&audio_path).unwrap(), b"same audio");
    assert!(sidecar_path.exists());
    assert_eq!(
        send(&env, delete_req("/v2/episodes/Flat%2FQueued")).await.0,
        StatusCode::CONFLICT,
    );

    let (_, first_restore) = send(&env, get(uri)).await;
    assert_eq!(first_restore["files"], old["files"]);
    assert_eq!(send(&env, post_json(restore, body)).await.0, StatusCode::OK);
    let (_, current) = send(&env, get(uri)).await;
    assert_eq!(current["files"], first_restore["files"]);
    assert_ne!(current["restoreRevision"], first_restore["restoreRevision"]);
    assert_eq!(send(&env, ack(first_restore)).await.0, StatusCode::CONFLICT);
    assert_eq!(send(&env, ack(current)).await.0, StatusCode::OK);
    assert!(!audio_path.exists());
    assert!(!sidecar_path.exists());
    assert!(!episode_store::restore_revision_path(
        &env.state.config.library_dir,
        id
    )
    .exists());
}

#[tokio::test]
async fn restore_preserves_distinct_flat_episode_files() {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let env = test_env();
    let id = "Flat/Local";
    write_sidecar(&env, id, Some("ja"), &[(0, "local", 0, 1000)]);
    let sidecar_path = env.state.sidecar_path(id);
    let sidecar = std::fs::read_to_string(&sidecar_path).unwrap();
    let audio = env.state.audio_path(id);
    let recap = env.state.recap_audio_path(id);
    let library = &env.state.config.library_dir;
    let subtitles = episode_store::restored_subtitles_path(library, id);
    std::fs::write(&audio, b"local").unwrap();
    std::fs::write(&subtitles, b"local subtitles").unwrap();
    let uri = "/v2/episodes/Flat%2FLocal/restore";

    for (incoming_audio, incoming_text, incoming_subs) in [
        (
            b"drive".as_slice(),
            sidecar.clone(),
            b"local subtitles".as_slice(),
        ),
        (
            b"local".as_slice(),
            sidecar.replace("local", "drive"),
            b"local subtitles".as_slice(),
        ),
        (
            b"local".as_slice(),
            sidecar.clone(),
            b"drive subtitles".as_slice(),
        ),
    ] {
        let payload = serde_json::json!({
            "audioBase64": b64.encode(incoming_audio),
            "sidecarJson": incoming_text,
            "subtitlesBase64": b64.encode(incoming_subs),
            "recapBase64": b64.encode(b"new recap"),
        });
        assert_eq!(
            send(&env, post_json(uri, payload)).await.0,
            StatusCode::CONFLICT
        );
        assert_eq!(std::fs::read(&audio).unwrap(), b"local");
        assert_eq!(std::fs::read(&subtitles).unwrap(), b"local subtitles");
        assert_eq!(std::fs::read_to_string(&sidecar_path).unwrap(), sidecar);
        assert!(!recap.exists());
        assert!(!episode_store::restore_revision_path(library, id).exists());
    }
}

#[tokio::test]
async fn restore_refuses_to_replace_an_episode_with_a_take_store() {
    use base64::Engine as _;
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "restore_store",
        "restore_store",
        "RestoreShow",
        "Taken",
    );
    let path = env.state.audio_path(&id);
    let original_audio = std::fs::read(&path).unwrap();
    let b64 = base64::engine::general_purpose::STANDARD;
    let sidecar = std::fs::read_to_string(env.state.sidecar_path(&id)).unwrap();
    let request = serde_json::json!({
        "sidecarJson": sidecar,
        "audioBase64": b64.encode(b"other audio"),
        "subtitlesBase64": b64.encode(b"other subtitles"),
    });
    let (status, body) = send(
        &env,
        post_json("/v2/episodes/RestoreShow%2FTaken/restore", request),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(std::fs::read(path).unwrap(), original_audio);
    assert!(!episode_store::restored_subtitles_path(
        &env.state.config.library_dir,
        &id,
    )
    .exists());
}

#[tokio::test]
async fn restore_writes_a_synced_episode_back_to_disk() {
    use base64::Engine as _;
    let env = test_env();
    let b64 = base64::engine::general_purpose::STANDARD;

    let sidecar = serde_json::json!({
        "title": "Restored Ep", "source": null, "lang": "ja",
        "spans": [],
        "lines": [{ "index": 0,
             "text": "hi",
             "startMs": 0,
             "endMs": 1000,
             "sourceStartMs": 0 }]
    });
    let full_subtitles =
        b"1\n00:00:00,000 --> 00:00:01,000\nA distinct full subtitle\n";
    let body = serde_json::json!({
        "sidecarJson": serde_json::to_string(&sidecar).unwrap(),
        "audioBase64": b64.encode(b"hello world"),
        "recapBase64": b64.encode(b"recap-bytes"),
        "subtitlesBase64": b64.encode(full_subtitles),
    });

    let (status, out) = send(
        &env,
        post_json("/v2/episodes/RestoreShow%2FEp1/restore", body),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "restore: {out}");
    assert_eq!(out["episodeId"], "RestoreShow/Ep1");
    assert_eq!(out["restoredSubtitles"], true);
    let response = build_router(env.state.clone())
        .oneshot(get("/v2/episodes/RestoreShow%2FEp1/subtitles"))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(bytes.as_ref(), full_subtitles);
    let (status, manifest) =
        send(&env, get("/v2/episodes/RestoreShow%2FEp1/sync-manifest")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(manifest["files"].as_array().unwrap().iter().any(|file| {
        file["kind"] == "subtitles" && file["size"] == full_subtitles.len()
    }));

    // The files landed where the deliverable lives.
    assert_eq!(
        std::fs::read(env.state.audio_path("RestoreShow/Ep1")).unwrap(),
        b"hello world"
    );
    assert_eq!(
        std::fs::read(env.state.recap_audio_path("RestoreShow/Ep1")).unwrap(),
        b"recap-bytes"
    );

    // And it's a first-class library episode again: listed + playable.
    let (_, listed) = send(&env, get("/v2/episodes")).await;
    let ids: Vec<&str> = listed["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&"RestoreShow/Ep1"), "{listed}");
    let (status, _) =
        send(&env, get("/v2/episodes/RestoreShow%2FEp1/audio")).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn restore_rejects_bad_input() {
    use base64::Engine as _;
    let env = test_env();
    let b64 = base64::engine::general_purpose::STANDARD;

    // Corrupt sidecar → 400, nothing written.
    let bad_sidecar = serde_json::json!({
        "sidecarJson": "{not valid",
        "audioBase64": b64.encode(b"x"),
    });
    let (status, _) =
        send(&env, post_json("/v2/episodes/S%2FE/restore", bad_sidecar)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        !env.state.audio_path("S/E").exists(),
        "nothing written on a bad sidecar"
    );

    // Non-base64 audio → 400.
    let sidecar = serde_json::json!({ "title": "T",
         "source": null,
         "lang": "ja",
         "spans": [],
         "lines": [] });
    let bad_audio = serde_json::json!({
        "sidecarJson": serde_json::to_string(&sidecar).unwrap(),
        "audioBase64": "!!! not base64 !!!",
    });
    let (status, _) =
        send(&env, post_json("/v2/episodes/S%2FE/restore", bad_audio)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Traversal id → 400 (with an otherwise-valid body, so it reaches the
    // guard).
    let ok_body = serde_json::json!({
        "sidecarJson": serde_json::to_string(&sidecar).unwrap(),
        "audioBase64": b64.encode(b"x"),
    });
    let (status, _) =
        send(&env, post_json("/v2/episodes/a%2Fb%2Fc/restore", ok_body)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}
