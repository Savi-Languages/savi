use super::fixtures::{
    ffmpeg_available, get, post_json, send, test_env, write_sidecar, TOKEN,
};
use super::*;

fn syn_entry(
    lemma: &str,
    occurrences: u64,
    line_indexes: &[u32],
) -> SynthesisEntry {
    SynthesisEntry {
        lemma: lemma.into(),
        reading: None,
        pos: "名詞".into(),
        occurrences,
        line_indexes: line_indexes.to_vec(),
        bucket: Some(Bucket::WordBox),
    }
}

fn box_summary(
    lemma: &str,
    graduation_candidate: bool,
) -> savi_core::vocab::LemmaSummary {
    savi_core::vocab::LemmaSummary {
        lemma: lemma.into(),
        exposures: 0,
        exposure_days: 0,
        last_seen_ms: 0,
        graduation_candidate,
    }
}

fn empty_synthesis() -> EpisodeSynthesis {
    EpisodeSynthesis {
        episode_id: "ep1".into(),
        lang: "xx".into(),
        reportable_tokens: 0,
        known_tokens: 0,
        new: vec![],
        word_box: vec![],
    }
}

#[test]
fn recap_selection_prefers_graduation_candidates_then_frequency() {
    let mut synthesis = empty_synthesis();
    // synthesize() emits word_box occurrences-desc; c is the rarest but a
    // graduation candidate, so it jumps the queue.
    synthesis.word_box = vec![
        syn_entry("a", 5, &[3, 4]),
        syn_entry("b", 3, &[1]),
        syn_entry("c", 1, &[9]),
    ];
    let report = BucketReport {
        new: vec![],
        word_box: vec![box_summary("c", true)],
    };

    let words = select_recap_words(&synthesis, &report, 2);
    assert_eq!(
        words,
        vec![
            recap::RecapWord {
                lemma: "c".into(),
                line_index: 9
            },
            recap::RecapWord {
                lemma: "a".into(),
                line_index: 3
            }, // FIRST line index
        ]
    );
}

#[test]
fn recap_selection_falls_back_to_new_entries_when_word_box_is_empty() {
    let mut synthesis = empty_synthesis();
    synthesis.new = vec![syn_entry("x", 4, &[2]), syn_entry("y", 1, &[5])];
    let report = BucketReport {
        new: vec![],
        word_box: vec![],
    };

    let words = select_recap_words(&synthesis, &report, 8);
    assert_eq!(
        words,
        vec![
            recap::RecapWord {
                lemma: "x".into(),
                line_index: 2
            },
            recap::RecapWord {
                lemma: "y".into(),
                line_index: 5
            },
        ]
    );
    assert_eq!(select_recap_words(&synthesis, &report, 1).len(), 1);
}

#[tokio::test]
async fn recap_builds_reel_from_flagged_words_and_serves_it_with_ranges() {
    if !ffmpeg_available() {
        eprintln!("skipping recap test: ffmpeg not on PATH");
        return;
    }
    let env = test_env();
    let work = tempfile::tempdir().unwrap();

    // Ingest a synthetic episode (same fixture as the ingest test).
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
                "episodeId": "ep-recap",
                "subtitlePath": srt,
                "audioPath": audio,
                "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    // Flag line 0 → word box {hola, mundo} drives the selection.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/events/flag",
            serde_json::json!({ "episodeId": "ep-recap", "lineId": 0 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/episodes/ep-recap/recap",
            serde_json::json!({ "limit": 8, "repeat": 2 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let words: Vec<&str> = body["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w.as_str().unwrap())
        .collect();
    assert_eq!(words, vec!["hola", "mundo"]);
    // Both words ride line 0 (condensed window [0, 2000]): per word
    // 2000 + 400 + 2000 = 4400; plus one 900 word gap → 9700 ms planned.
    let duration = body["durationMs"].as_i64().unwrap();
    assert!((duration - 9700).abs() <= 400, "durationMs was {duration}");
    assert!(
        env.state.recap_audio_path("ep-recap").is_file(),
        "recap m4a must exist"
    );

    // Served like episode audio: 200, and 206 on a Range request.
    let (status, _) =
        send(&env, get("/v2/episodes/ep-recap/recap/audio")).await;
    assert_eq!(status, StatusCode::OK);

    let ranged = Request::builder()
        .uri("/v2/episodes/ep-recap/recap/audio")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::RANGE, "bytes=0-3")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone())
        .oneshot(ranged)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(bytes.len(), 4);
}

#[tokio::test]
async fn recap_audio_404s_when_no_recap_was_built() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola", 0, 1000)]);

    let (status, _) = send(&env, get("/v2/episodes/ep1/recap/audio")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // And building a recap for an unknown episode 404s too.
    let (status, _) = send(
        &env,
        post_json("/v2/episodes/nope/recap", serde_json::json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn recap_400s_when_episode_has_no_recap_worthy_words() {
    let env = test_env();
    // Only noise tokens → synthesis new AND word box are both empty.
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "noise_wa noise_desu", 0, 1000)],
    );

    let (status, body) = send(
        &env,
        post_json("/v2/episodes/ep1/recap", serde_json::json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {body}");
}

// ── Capture session routes ───────────────────────────────────────────────
