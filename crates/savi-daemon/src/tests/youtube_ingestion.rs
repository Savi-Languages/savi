use super::fixtures::{ffmpeg_available, get, post_json, send, test_env};
use super::*;

fn yt_dlp_available() -> bool {
    crate::proc::tool("yt-dlp")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// The validation half of `/v2/ingest/youtube`: everything that must be
/// rejected before a byte crosses the network. No yt-dlp, no connection — that
/// is the point, a bad request must never reach the child process.
#[tokio::test]
async fn youtube_ingest_rejects_bad_urls_before_reaching_the_network() {
    let env = test_env();
    for url in [
        "https://vimeo.com/123456",
        "https://www.youtube.com/playlist?list=PLabc",
        "--write-subs",
        "file:///etc/passwd",
        "",
    ] {
        let (status, body) = send(
            &env,
            post_json("/v2/ingest/youtube", serde_json::json!({ "url": url })),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "url {url:?} → body: {body}"
        );
        assert!(
            body["error"]
                .as_str()
                .unwrap()
                .contains("not a YouTube video"),
            "url {url:?} → body: {body}"
        );
    }
}

#[tokio::test]
async fn youtube_ingest_rejects_a_traversing_episode_id() {
    let env = test_env();
    for bad_id in ["../escape", "a/b/c", ".hidden"] {
        let (status, body) = send(
            &env,
            post_json(
                "/v2/ingest/youtube",
                serde_json::json!({ "url": "dQw4w9WgXcQ",
                     "episodeId": bad_id }),
            ),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "id {bad_id:?} → body: {body}"
        );
        assert!(
            body["error"]
                .as_str()
                .unwrap()
                .contains("invalid episode id"),
            "id {bad_id:?} → body: {body}"
        );
    }
}

#[tokio::test]
async fn youtube_ingest_requires_a_credential() {
    let env = test_env();
    let request = Request::builder()
        .method("POST")
        .uri("/v2/ingest/youtube")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"url":"dQw4w9WgXcQ"}"#))
        .unwrap();
    let response = build_router(env.state.clone())
        .oneshot(request)
        .await
        .unwrap();
    assert_eq!(
        response.status(),
        StatusCode::UNAUTHORIZED,
        "loopback is not a trust boundary"
    );
}

/// The real thing, end to end: YouTube → condensed episode → served audio.
///
/// Gated on `SAVI_YOUTUBE_E2E=1` plus yt-dlp and ffmpeg, because it hits the
/// network and downloads a few MB. The fixture has genuine author-uploaded
/// Japanese captions, so it also exercises the human-trust tier.
#[tokio::test]
async fn youtube_ingest_end_to_end_against_the_real_service() {
    if std::env::var("SAVI_YOUTUBE_E2E").as_deref() != Ok("1") {
        eprintln!("skipping youtube e2e: set SAVI_YOUTUBE_E2E=1 to run");
        return;
    }
    if !ffmpeg_available() || !yt_dlp_available() {
        eprintln!("skipping youtube e2e: ffmpeg/yt-dlp not on PATH");
        return;
    }
    let env = test_env();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/ingest/youtube",
            serde_json::json!({
                "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "lang": "ja"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    assert_eq!(body["episodeId"], "yt-dQw4w9WgXcQ");
    assert_eq!(body["videoId"], "dQw4w9WgXcQ");
    assert_eq!(
        body["captionTrust"], "human",
        "this video has author-uploaded ja captions"
    );
    assert_eq!(body["captionLangTag"], "ja");
    assert_eq!(
        body["collapsedCues"], 0,
        "human captions are never collapsed"
    );
    assert!(body["totalLines"].as_u64().unwrap() > 10, "body: {body}");

    // Timeline-true: the audio is the video we asked for, and the condensed
    // dialogue is a strict subset of it.
    let video_ms = body["videoDurationMs"].as_i64().unwrap();
    let source_ms = body["sourceDurationMs"].as_i64().unwrap();
    let kept_ms = body["keptDurationMs"].as_i64().unwrap();
    assert!(
        (video_ms - source_ms).abs() < 2000,
        "video {video_ms} vs audio {source_ms}"
    );
    assert!(
        kept_ms > 0 && kept_ms < source_ms,
        "kept {kept_ms} of {source_ms}"
    );

    // Deliverables exist; the scratch download does not.
    assert!(
        env.state.audio_path("yt-dQw4w9WgXcQ").exists(),
        "condensed m4a"
    );
    assert!(
        !env.state
            .config
            .library_dir
            .join(".youtube")
            .join("dQw4w9WgXcQ")
            .exists(),
        "the raw full-length download must not be left behind"
    );

    // Provenance landed in the sidecar.
    let sidecar = env.state.load_sidecar("yt-dQw4w9WgXcQ").unwrap();
    assert_eq!(sidecar.caption_trust.as_deref(), Some("human"));
    assert_eq!(sidecar.lang.as_deref(), Some("ja"));
    assert_eq!(
        sidecar.source.as_deref(),
        Some("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    );
    assert!(sidecar.title.is_some());

    // And the loop closes: listed, and the condensed audio is servable.
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let ids: Vec<&str> = listing["episodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["yt-dQw4w9WgXcQ"]);

    let (status, _) =
        send(&env, get("/v2/episodes/yt-dQw4w9WgXcQ/audio")).await;
    assert_eq!(status, StatusCode::OK, "condensed audio must be servable");
}

/// The rolling-window collapse against **real** YouTube ASR.
///
/// This is the one thing synthetic fixtures cannot prove: YouTube's auto-
/// caption format is live, and if the collapse stops matching it the failure is
/// silent — duplicated text quietly inflating every per-lemma exposure count.
///
/// It drives `download` + `normalize_subtitles` directly with a forced `Auto`
/// track rather than going through the route, because `choose_track` rightly
/// prefers human captions and most durable test videos have them. Asserting on
/// the *invariant* (no cue restates its predecessor) rather than on specific
/// strings keeps it from rotting when YouTube re-runs its ASR.
#[tokio::test]
async fn youtube_rolling_window_collapse_against_real_asr() {
    if std::env::var("SAVI_YOUTUBE_E2E").as_deref() != Ok("1") {
        eprintln!("skipping youtube asr e2e: set SAVI_YOUTUBE_E2E=1 to run");
        return;
    }
    if !yt_dlp_available() {
        eprintln!("skipping youtube asr e2e: yt-dlp not on PATH");
        return;
    }
    use crate::youtube::{self, CaptionTrust, TrackChoice};

    let dir = tempfile::tempdir().unwrap();
    let track = TrackChoice {
        lang_tag: "en".into(),
        trust: CaptionTrust::Auto,
    };
    // Subtitles only — no audio needed to test the caption normalization.
    let subs = tokio::task::spawn_blocking({
        let dir = dir.path().to_path_buf();
        move || youtube::download_subtitles_only("dQw4w9WgXcQ", &track, &dir)
    })
    .await
    .unwrap()
    .expect("download real auto-captions");

    let raw = crate::condense::parse_subtitles(
        &std::fs::read_to_string(&subs).unwrap(),
    )
    .unwrap();
    assert!(
        raw.len() > 20,
        "expected a real ASR track, got {} cues",
        raw.len()
    );

    let (normalized, removed) =
        youtube::normalize_subtitles(&subs, CaptionTrust::Auto)
            .expect("normalize");
    assert!(
        removed > 0,
        "real ASR always has rolling windows to collapse ({} cues)",
        raw.len()
    );

    let collapsed = crate::condense::parse_subtitles(
        &std::fs::read_to_string(&normalized).unwrap(),
    )
    .unwrap();
    assert!(
        !collapsed.is_empty(),
        "collapse must not empty the transcript"
    );

    // The invariant the collapse exists to guarantee.
    //
    // `starts_with` alone is too weak, which is how a real duplication bug hid
    // behind this test: after a growth step the previous KEPT cue is only the
    // suffix the window grew by, so a re-emitted accumulated window ("hello
    // world this is next indeed" following "this is next") does not START with
    // it and slips through — it CONTAINS it. Length-guarded so a genuinely
    // repeated short word (「うん」) isn't mistaken for duplication.
    for pair in collapsed.windows(2) {
        let (previous, current) = (&pair[0].text, &pair[1].text);
        assert_ne!(
            previous, current,
            "adjacent duplicate survived the collapse"
        );
        assert!(
            !current.starts_with(previous.as_str()),
            "a rolling window survived uncollapsed: {previous:?} then \
                 {current:?}"
        );
        if previous.chars().count() >= 6 {
            assert!(
                !current.contains(previous.as_str()),
                "a re-emitted accumulated window survived: {previous:?} inside \
                     {current:?}"
            );
        }
    }

    // Collapsing an already-collapsed track is a no-op on real data too.
    let twice = youtube::collapse_rolling_captions(&collapsed);
    assert_eq!(
        twice.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(),
        collapsed
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>(),
        "collapse must be idempotent on live ASR"
    );
    // Bridge cues are gone: every kept cue carries real duration.
    for line in &collapsed {
        assert!(
            line.end_ms > line.start_ms,
            "zero-width cue survived: {line:?}"
        );
    }
    eprintln!(
        "real ASR: {} raw cues → {} collapsed ({removed} removed)",
        raw.len(),
        collapsed.len()
    );
}

/// Asking for a language the video only has via ASR-translation must be
/// refused with an explanation, not silently ingested.
#[tokio::test]
async fn youtube_ingest_refuses_a_machine_translated_track() {
    if std::env::var("SAVI_YOUTUBE_E2E").as_deref() != Ok("1")
        || !yt_dlp_available()
    {
        eprintln!(
            "skipping youtube translated-track test: set SAVI_YOUTUBE_E2E=1"
        );
        return;
    }
    let env = test_env();
    // The fixture has human de/en/es/ja/pt tracks. Welsh is not among them,
    // and auto-Welsh is a translation of English ASR — so both tiers refuse.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/ingest/youtube",
            serde_json::json!({ "url": "dQw4w9WgXcQ",
                 "lang": "cy",
                 "allowAutoCaptions": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "body: {body}");
    let error = body["error"].as_str().unwrap();
    assert!(
        error.contains("machine-TRANSLATED"),
        "expected a translation refusal: {error}"
    );
}
