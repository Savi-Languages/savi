use super::fixtures::{
    get, get_split, post_json, post_json_split, provision_owner, send,
    test_env, write_sidecar,
};
use super::sync_fixtures::{seed_synced_episode, HELLO_MD5};
use super::*;

#[tokio::test]
async fn sync_manifest_allows_only_the_verified_capture_owner() {
    let env = test_env();
    let lib = &env.state.config.library_dir;
    let audio = lib.join("test-take.m4a");
    std::fs::write(&audio, b"synthetic audio").unwrap();
    let mut store = episode_store::EpisodeStore::open_or_create(
        lib,
        "ep",
        "capture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        Some("xx".into()),
        "srt",
    )
    .unwrap();
    let id = store.library_id().to_string();
    write_sidecar(&env, &id, Some("xx"), &[(0, "hi", 0, 1000)]);
    let uri = format!("/v2/episodes/{}/sync-manifest", id.replace('/', "%2F"));
    let base = &env.state.config.cloud_url;
    env.state.outbox.bind(base, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    let owner = env.state.outbox.producer("alice");
    let alice_manifest = || get_split(&uri, &alice);

    assert_eq!(
        send(&env, alice_manifest()).await.1["driveSyncEligible"],
        false
    );
    store
        .add_captured_take(&audio, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    assert_eq!(
        send(&env, alice_manifest()).await.1["driveSyncEligible"],
        true
    );
    assert_eq!(send(&env, get(&uri)).await.1["driveSyncEligible"], false);

    env.state.outbox.bind(base, "bob");
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    let bob_manifest = || get_split(&uri, &bob);
    assert_eq!(
        send(&env, bob_manifest()).await.1["driveSyncEligible"],
        false
    );
    let owner = env.state.outbox.producer("bob");
    store
        .add_captured_take(&audio, vec![(1000, 2000)], 2000, owner.0.as_deref())
        .unwrap();
    assert_eq!(
        send(&env, bob_manifest()).await.1["driveSyncEligible"],
        false
    );

    env.state.outbox.bind(base, "alice");
    provision_owner(&env, "alice").await;
    assert_eq!(
        send(&env, alice_manifest()).await.1["driveSyncEligible"],
        false
    );
}

#[tokio::test]
async fn sync_manifest_refuses_automatic_delete_after_recapture() {
    let env = test_env();
    let lib = &env.state.config.library_dir;
    let src = lib.join("recapture.m4a");
    std::fs::write(&src, b"original").unwrap();
    let mut store = episode_store::EpisodeStore::open_or_create(
        lib,
        "ep",
        "recapture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    let id = store.library_id().to_string();
    write_sidecar(&env, &id, Some("xx"), &[(0, "hi", 0, 1000)]);
    let audio_path = env.state.audio_path(&id);
    std::fs::write(&audio_path, b"original").unwrap();
    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(&env, "alice").await;
    let alice = auth_jwt::test_keys::token("alice");
    let owner = env.state.outbox.producer("alice");
    store
        .add_captured_take(&src, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    let episode_url = format!("/v2/episodes/{}", id.replace('/', "%2F"));
    let manifest =
        || get_split(&format!("{episode_url}/sync-manifest"), &alice);
    let old = send(&env, manifest()).await.1;
    let version = old["syncVersion"].as_str().unwrap();
    assert!(old["files"].as_array().unwrap()[0]["sha256"].is_string());
    let delete = |query: &str| {
        let mut req = get_split(&format!("{episode_url}{query}"), &alice);
        *req.method_mut() = Method::DELETE;
        req
    };
    assert_eq!(send(&env, delete("")).await.0, StatusCode::CONFLICT);
    std::fs::write(&audio_path, b"changed!").unwrap();
    assert_eq!(
        send(&env, delete(&format!("?syncVersion={version}")))
            .await
            .0,
        StatusCode::CONFLICT
    );
    std::fs::write(&audio_path, b"original").unwrap();
    // A new take with the same deliverable bytes is still another capture
    // version.
    store
        .add_captured_take(&src, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    assert_ne!(send(&env, manifest()).await.1["syncVersion"], version);
    let stale = format!("?syncVersion={version}");
    assert_eq!(send(&env, delete(&stale)).await.0, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(&audio_path).unwrap(), b"original");
    let current = send(&env, manifest()).await.1;
    let version = current["syncVersion"].as_str().unwrap();
    store
        .add_captured_take(&src, vec![(1000, 2000)], 2000, None)
        .unwrap();
    std::fs::write(&audio_path, b"new local").unwrap();
    assert_eq!(
        send(&env, delete(&format!("?syncVersion={version}")))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(std::fs::read(&audio_path).unwrap(), b"new local");
    assert_eq!(send(&env, delete("?force=true")).await.0, StatusCode::OK);
    assert!(!audio_path.exists());

    let mut fresh = episode_store::EpisodeStore::open_or_create(
        lib,
        "ep",
        "recapture",
        Some("Show".into()),
        None,
        Some("Ep".into()),
        None,
        "srt",
    )
    .unwrap();
    assert_eq!(fresh.library_id(), id);
    write_sidecar(&env, &id, Some("xx"), &[(0, "hi", 0, 1000)]);
    std::fs::write(&audio_path, b"original").unwrap();
    fresh
        .add_captured_take(&src, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    let fresh_manifest = send(&env, manifest()).await.1;
    assert_ne!(fresh_manifest["syncVersion"], old["syncVersion"]);
    let ack = |token: &str| {
        let mut req = post_json_split(
            &format!("{episode_url}/sync-manifest"),
            token,
            fresh_manifest.clone(),
        );
        *req.method_mut() = Method::DELETE;
        req
    };
    let bob = auth_jwt::test_keys::token("bob");
    assert_eq!(send(&env, ack(&bob)).await.0, StatusCode::CONFLICT);
    assert!(audio_path.exists());
    assert_eq!(send(&env, ack(&alice)).await.0, StatusCode::OK);
    assert!(!audio_path.exists());
}

#[tokio::test]
async fn sync_manifest_reports_hashes_identity_and_quiescence() {
    let env = test_env();
    let id = seed_synced_episode(
        &env,
        "netflix:sync-ep",
        "sync_cap",
        "SyncShow",
        "Ep1",
    );
    assert_eq!(id, "SyncShow/Ep1");

    let (status, m) =
        send(&env, get("/v2/episodes/SyncShow%2FEp1/sync-manifest")).await;
    assert_eq!(status, StatusCode::OK, "manifest: {m}");
    assert_eq!(m["episodeId"], "SyncShow/Ep1");
    assert_eq!(
        m["captureId"], "sync_cap",
        "identity is the capture id, not the path"
    );
    assert_eq!(m["lang"], "ja");
    assert_eq!(m["capturing"], false);
    assert_eq!(m["lastTakeAtMs"], 999, "newest take, not the first");
    assert_eq!(m["subtitlesFormat"], "srt");

    let files = m["files"].as_array().unwrap();
    let kinds: Vec<&str> =
        files.iter().map(|f| f["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["audio", "sidecar", "recap", "subtitles"], "{m}");
    let audio = files.iter().find(|f| f["kind"] == "audio").unwrap();
    assert_eq!(audio["md5"], HELLO_MD5, "md5 must be of the real bytes");
    assert_eq!(audio["size"], 11);
}

#[tokio::test]
async fn capture_transcript_finish_switches_sync_and_playback_to_new_format() {
    let env = test_env();
    let episode = "netflix:format-change";
    let capture_id = capture::safe(episode);
    let id =
        seed_synced_episode(&env, episode, &capture_id, "Format", "Episode");
    assert_eq!(id, "Format/Episode");
    let lib = &env.state.config.library_dir;
    let dir = lib.join(".episodes").join(&capture_id);
    let original = std::fs::read(dir.join("subtitles.srt")).unwrap();
    let track = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nnew track\n";
    for (route, body) in [
        (
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": episode, "audio": false
            }),
        ),
        (
            "/v2/capture/subtitles",
            serde_json::json!({
                "captureId": capture_id, "content": track, "format": "vtt"
            }),
        ),
    ] {
        let (status, reply) = send(&env, post_json(route, body)).await;
        assert_eq!(status, StatusCode::OK, "{reply}");
    }
    let (status, finished) = send(
        &env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({
                "captureId": capture_id
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{finished}");
    assert_eq!(finished["transcriptOnly"], true);
    assert_eq!(std::fs::read(dir.join("subtitles.srt")).unwrap(), original);
    assert_eq!(
        std::fs::read(dir.join("subtitles.vtt")).unwrap(),
        track.as_bytes()
    );

    let (status, manifest) =
        send(&env, get("/v2/episodes/Format%2FEpisode/sync-manifest")).await;
    assert_eq!(status, StatusCode::OK, "{manifest}");
    assert_eq!(manifest["subtitlesFormat"], "vtt");
    assert_eq!(manifest["lastTakeAtMs"], 999);
    let entry = manifest["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["kind"] == "subtitles")
        .unwrap();
    use sha2::Digest;
    let bytes = track.as_bytes();
    let md5 = format!("{:x}", md5::Md5::digest(bytes));
    let sha256 = format!("{:x}", sha2::Sha256::digest(bytes));
    assert_eq!(entry["size"], bytes.len() as u64);
    assert_eq!(entry["md5"], md5);
    assert_eq!(entry["sha256"], sha256);

    let reply = build_router(env.state.clone())
        .oneshot(get("/v2/episodes/Format%2FEpisode/subtitles"))
        .await
        .unwrap();
    assert_eq!(reply.status(), StatusCode::OK);
    let body = reply.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(body.as_ref(), track.as_bytes());
    assert_eq!(episode_transcript(lib, episode).unwrap(), ["new track"]);
}

#[tokio::test]
async fn sync_manifest_flat_ingest_has_no_capture_identity() {
    let env = test_env();
    write_sidecar(&env, "flat-ep", Some("es"), &[(0, "hola", 0, 1000)]);
    std::fs::write(env.state.audio_path("flat-ep"), b"hello world").unwrap();

    let (status, m) =
        send(&env, get("/v2/episodes/flat-ep/sync-manifest")).await;
    assert_eq!(status, StatusCode::OK, "manifest: {m}");
    assert!(m["captureId"].is_null());
    assert!(m["lastTakeAtMs"].is_null());
    assert!(m["subtitlesFormat"].is_null());
    let kinds: Vec<&str> = m["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, vec!["audio", "sidecar"]);

    let (status, _) = send(&env, get("/v2/episodes/nope/sync-manifest")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn raw_sidecar_bytes_match_the_manifest_md5() {
    use md5::Digest;
    let env = test_env();
    seed_synced_episode(&env, "netflix:raw-ep", "raw_cap", "RawShow", "Ep1");

    // The manifest hashes the ON-DISK sidecar file.
    let (_, m) =
        send(&env, get("/v2/episodes/RawShow%2FEp1/sync-manifest")).await;
    let want = m["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["kind"] == "sidecar")
        .unwrap()["md5"]
        .as_str()
        .unwrap()
        .to_string();

    // The raw endpoint must serve byte-identical content (same md5) — this is
    // what makes upload verification consistent (parsed /v2/episodes/{id}
    // re-serializes and would NOT match).
    let res = build_router(env.state.clone())
        .oneshot(get("/v2/episodes/RawShow%2FEp1/sidecar"))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers()[header::CONTENT_TYPE].to_str().unwrap(),
        "application/json"
    );
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let got: String = md5::Md5::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(got, want, "raw sidecar md5 must equal the manifest md5");
}
