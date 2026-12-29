use super::fixtures::{
    capture_test_env, delete_req, ffmpeg_available, get, post_json, send,
    TestEnv, TOKEN,
};
use super::*;

/// Run one full capture cycle (start → one tone segment → subtitles → finish)
/// for `episode_id`, returning the finish response body. Re-using the same
/// `episode_id` appends another take to the same episode store.
pub(super) async fn capture_take(
    env: &TestEnv,
    episode_id: &str,
    show: &str,
    show_id: Option<&str>,
    title: &str,
    seg_media_ms: i64,
    tone_secs: u32,
    subtitles: &str,
) -> serde_json::Value {
    let (status, body) = send(
        env,
        post_json(
            "/v2/capture/start",
            serde_json::json!({
                "episodeId": episode_id, "show": show, "showId": show_id,
                "title": title, "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capture_id = body["captureId"].as_str().unwrap().to_string();

    let work = tempfile::tempdir().unwrap();
    let wav = work.path().join("seg.wav");
    let ok = crate::proc::tool("ffmpeg")
        .args([
            "-f",
            "lavfi",
            "-i",
            &format!("sine=frequency=440:duration={tone_secs}"),
            "-y",
        ])
        .arg(&wav)
        .output()
        .unwrap();
    assert!(ok.status.success());
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/v2/capture/chunk?captureId={capture_id}&segmentId=s0\
             &mediaTimeMs={seg_media_ms}&rate=1"
        ))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "audio/wav")
        .body(Body::from(std::fs::read(&wav).unwrap()))
        .unwrap();
    let (status, _) = send(env, req).await;
    assert_eq!(status, StatusCode::OK);

    let (status, _) = send(
        env,
        post_json(
            "/v2/capture/subtitles",
            serde_json::json!({ "captureId": capture_id,
                 "content": subtitles,
                 "format": "srt" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = send(
        env,
        post_json(
            "/v2/capture/finish",
            serde_json::json!({ "captureId": capture_id }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "finish body: {body}");
    body
}

#[tokio::test]
async fn takes_accumulate_across_captures_and_dashboard_edits_rebuild() {
    if !ffmpeg_available() {
        eprintln!("skipping takes test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();
    // Percent-encoded deliverable id ("Takes Show/Multi") for the takes routes.
    let id = "Takes%20Show%2FMulti";

    // First watch: media 0..2s, one line ("uno") inside it.
    let b1 = capture_take(
        &env,
        "netflix:takes-ep",
        "Takes Show",
        None,
        "Multi",
        0,
        2,
        "1\n00:00:00,500 --> 00:00:01,500\nuno\n",
    )
    .await;
    assert_eq!(b1["episodeId"], "Takes Show/Multi");

    let find_ep = |listing: &serde_json::Value| -> serde_json::Value {
        listing["episodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "Takes Show/Multi")
            .unwrap()
            .clone()
    };
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    assert_eq!(find_ep(&listing)["takeCount"], 1, "one capture → one take");

    // Second watch of the SAME episode: media 1..3s (overlaps 1..2s) + a new
    // line ("dos") at 2.6..3.0s that only the second take's audio covers.
    let subs2 = "1\n00:00:00,500 --> 00:00:01,500\nuno\n\n2\n00:00:02,600 --> \
         00:00:03,000\ndos\n";
    let b2 = capture_take(
        &env,
        "netflix:takes-ep",
        "Takes Show",
        None,
        "Multi",
        1000,
        2,
        subs2,
    )
    .await;
    assert_eq!(
        b2["episodeId"], "Takes Show/Multi",
        "same episode → same deliverable"
    );
    assert_eq!(b2["totalLines"], 2, "union 0..3s keeps both lines");

    let (_, listing) = send(&env, get("/v2/episodes")).await;
    assert_eq!(
        find_ep(&listing)["takeCount"],
        2,
        "re-watch appended a second take"
    );

    // List takes: two, in priority order, with their covered ranges.
    let (status, takes) =
        send(&env, get(&format!("/v2/episodes/{id}/takes"))).await;
    assert_eq!(status, StatusCode::OK, "takes body: {takes}");
    assert_eq!(takes["libraryId"], "Takes Show/Multi");
    let max_ms = takes["episodeMaxMs"].as_i64().unwrap();
    assert!((2900..=3100).contains(&max_ms), "episodeMaxMs was {max_ms}");
    let arr = takes["takes"].as_array().unwrap();
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0]["takeId"], "take-0001");
    assert_eq!(arr[1]["takeId"], "take-0002");
    // Media starts are exact (passed as mediaTimeMs); ends are measured.
    assert_eq!(arr[0]["coveredRanges"][0][0], 0);
    assert_eq!(arr[1]["coveredRanges"][0][0], 1000);
    assert!(
        arr[0]["enabled"].as_bool().unwrap()
            && arr[1]["enabled"].as_bool().unwrap()
    );

    // Preview a take's audio — 200, and a Range request 206.
    let (status, _) = send(
        &env,
        get(&format!("/v2/episodes/{id}/takes/take-0001/audio")),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let ranged = Request::builder()
        .uri(format!("/v2/episodes/{id}/takes/take-0001/audio"))
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::RANGE, "bytes=0-3")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone())
        .oneshot(ranged)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);

    // Disable take 2 → rebuild drops its unique line ("dos").
    let (status, body) = send(
        &env,
        post_json(
            &format!("/v2/episodes/{id}/takes/select"),
            serde_json::json!({ "enabled": { "take-0002": false } }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "select body: {body}");
    assert_eq!(body["totalLines"], 1, "only take 1's line remains");

    // Deleting the only enabled take is refused.
    let (status, _) = send(
        &env,
        delete_req(&format!("/v2/episodes/{id}/takes/take-0001")),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Re-enable + reorder (take 2 wins overlaps), then delete take 1 → ok.
    let (status, _) = send(
        &env,
        post_json(
            &format!("/v2/episodes/{id}/takes/select"),
            serde_json::json!({ "order": ["take-0002", "take-0001"],
                 "enabled": { "take-0002": true } }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = send(
        &env,
        delete_req(&format!("/v2/episodes/{id}/takes/take-0001")),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // One take left; deleting it is refused (can't remove the only take).
    let (_, takes) = send(&env, get(&format!("/v2/episodes/{id}/takes"))).await;
    assert_eq!(takes["takes"].as_array().unwrap().len(), 1);
    let (status, _) = send(
        &env,
        delete_req(&format!("/v2/episodes/{id}/takes/take-0002")),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

// ── Anki (no live Anki: upstream error mapping only) ─────────────────────

/// The cross-session merge: day 1's half was synced to the cloud and locally
/// deleted; day 2 captured only the other half. Importing the synced
/// deliverable reconstructs it as a take and the rebuild covers BOTH halves.
#[tokio::test]
async fn take_import_merges_a_synced_first_half_and_is_idempotent() {
    if !ffmpeg_available() {
        eprintln!("skipping take_import test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();
    let id = "Import%20Show%2FEp";

    // Day 2's LOCAL capture: only the SECOND half (media 3..5s → line "dos").
    let subs = "1\n00:00:00,500 --> 00:00:01,500\nuno\n\n2\n00:00:03,600 --> \
         00:00:04,000\ndos\n";
    let b = capture_take(
        &env,
        "netflix:import-ep",
        "Import Show",
        None,
        "Ep",
        3000,
        2,
        subs,
    )
    .await;
    assert_eq!(b["episodeId"], "Import Show/Ep");
    let (_, ep) = send(&env, get(&format!("/v2/episodes/{id}"))).await;
    assert_eq!(
        ep["lines"].as_array().unwrap().len(),
        1,
        "local-only build keeps just 'dos'"
    );

    // The "remote" (day 1) deliverable: 2s of condensed audio whose sidecar
    // span map says it came from source 0..2s — the window holding "uno".
    let work = tempfile::tempdir().unwrap();
    let remote = work.path().join("remote.m4a");
    let ok = crate::proc::tool("ffmpeg")
        .args([
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=550:duration=2",
            "-c:a",
            "aac",
            "-y",
        ])
        .arg(&remote)
        .output()
        .unwrap();
    assert!(ok.status.success());
    use base64::Engine as _;
    let audio_b64 = base64::engine::general_purpose::STANDARD
        .encode(std::fs::read(&remote).unwrap());
    let sidecar_json = serde_json::json!({
        "title": "Ep", "source": null, "lang": "xx",
        "spans": [{ "sourceStartMs": 0,
             "sourceEndMs": 2000,
             "condensedStartMs": 0 }],
        "lines": []
    })
    .to_string();

    let import = serde_json::json!({
        "sidecarJson": sidecar_json,
        "audioBase64": audio_b64,
        "sourceMd5": "remote-md5-1",
        "createdAtMs": 5,
    });
    let (status, body) = send(
        &env,
        post_json(&format!("/v2/episodes/{id}/takes/import"), import.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "import body: {body}");
    assert_eq!(body["ok"], true);
    assert_eq!(body["alreadyImported"], false);
    assert_eq!(body["coveredMs"], 2000);

    // The rebuilt deliverable covers BOTH halves now.
    let (_, ep) = send(&env, get(&format!("/v2/episodes/{id}"))).await;
    assert_eq!(
        ep["lines"].as_array().unwrap().len(),
        2,
        "merged build has 'uno' AND 'dos'"
    );
    let (_, takes) = send(&env, get(&format!("/v2/episodes/{id}/takes"))).await;
    assert_eq!(
        takes["takes"].as_array().unwrap().len(),
        2,
        "the import is a real take"
    );

    // Same remote file again → recognized, not duplicated.
    let (status, body) = send(
        &env,
        post_json(&format!("/v2/episodes/{id}/takes/import"), import),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["alreadyImported"], true);
    let (_, takes) = send(&env, get(&format!("/v2/episodes/{id}/takes"))).await;
    assert_eq!(
        takes["takes"].as_array().unwrap().len(),
        2,
        "no duplicate take"
    );
}

#[tokio::test]
async fn take_import_404s_without_a_local_store() {
    let env = capture_test_env();
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episodes/No%20Show%2FNothing/takes/import",
            serde_json::json!({
                "sidecarJson": "{}", "audioBase64": "", "sourceMd5": "x"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
