use super::fixtures::{ffmpeg_available, get, post_json, send, test_env};
use super::*;

#[tokio::test]
async fn ingest_condenses_and_registers_episode() {
    if !ffmpeg_available() {
        eprintln!("skipping ingest test: ffmpeg not on PATH");
        return;
    }
    let env = test_env();
    let work = tempfile::tempdir().unwrap();

    let audio = work.path().join("source.wav");
    let status = crate::proc::tool("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=10", "-y"])
        .arg(&audio)
        .output()
        .unwrap();
    assert!(status.status.success());

    let srt = work.path().join("ep.srt");
    std::fs::write(
        &srt,
        "1\n00:00:01,000 --> 00:00:02,500\nhola mundo\n\n2\n00:00:05,000 --> \
             00:00:06,000\nadios amigo\n",
    )
    .unwrap();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/ingest",
            serde_json::json!({
                "episodeId": "ep-test",
                "subtitlePath": srt,
                "audioPath": audio,
                "title": "Test Episode",
                "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["totalLines"], 2);

    // Sidecar metadata patched + episode listed.
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let eps = listing["episodes"].as_array().unwrap();
    assert_eq!(eps.len(), 1);
    assert_eq!(eps[0]["title"], "Test Episode");
    assert_eq!(eps[0]["lang"], "xx");
    assert!(env.state.audio_path("ep-test").exists());

    // And the loop closes: synthesis works on the ingested episode.
    let (status, report) =
        send(&env, get("/v2/episodes/ep-test/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    // hola mundo adios amigo
    assert_eq!(report["new"].as_array().unwrap().len(), 4);
}

// ── YouTube ingest ───────────────────────────────────────────────────────
