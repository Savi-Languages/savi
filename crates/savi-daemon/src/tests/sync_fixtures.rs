use super::fixtures::{provision_owner, write_sidecar, TestEnv};
use super::*;

/// md5("hello world") — proves the manifest hashes the actual bytes.
pub(super) const HELLO_MD5: &str = "5eb63bbbe01eeed093cb22bb8f5acdc3";

/// Seed a captured episode end-to-end on disk: take store (subtitles + two
/// takes), deliverable sidecar + audio (`b"hello world"`), and a recap file.
/// Returns the library id (`SyncShow/Ep1`-style).
pub(super) fn seed_synced_episode(
    env: &TestEnv,
    episode_id: &str,
    capture_id: &str,
    show: &str,
    ep: &str,
) -> String {
    let lib = &env.state.config.library_dir;
    let src = lib.join("src.m4a");
    std::fs::write(&src, b"take-bytes").unwrap();
    let mut store = episode_store::EpisodeStore::open_or_create(
        lib,
        episode_id,
        capture_id,
        Some(show.into()),
        None,
        Some(ep.into()),
        Some("ja".into()),
        "srt",
    )
    .unwrap();
    store
        .write_subtitles("1\n00:00:00,000 --> 00:00:01,000\nhi\n", "srt")
        .unwrap();
    store.add_take(&src, vec![(0, 1000)], 111).unwrap();
    store.add_take(&src, vec![(500, 2000)], 999).unwrap();
    let id = store.library_id().to_string();

    write_sidecar(env, &id, Some("ja"), &[(0, "hi", 0, 1000)]);
    std::fs::write(env.state.audio_path(&id), b"hello world").unwrap();
    std::fs::write(env.state.recap_audio_path(&id), b"recap-bytes").unwrap();
    id
}

pub(super) async fn seed_owned_sync_capture(
    env: &TestEnv,
) -> (String, std::path::PathBuf) {
    let library = &env.state.config.library_dir;
    let mut episode = episode_store::EpisodeStore::open_or_create(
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
    let id = episode.library_id().to_string();
    let audio = env.state.audio_path(&id);
    write_sidecar(env, &id, Some("xx"), &[(0, "hi", 0, 1000)]);
    std::fs::write(&audio, b"original").unwrap();
    env.state.outbox.bind(&env.state.config.cloud_url, "alice");
    provision_owner(env, "alice").await;
    let owner = env.state.outbox.producer("alice");
    episode
        .add_captured_take(&audio, vec![(0, 1000)], 1000, owner.0.as_deref())
        .unwrap();
    episode.write_subtitles("original", "srt").unwrap();
    (id, episode.subtitles_path())
}
