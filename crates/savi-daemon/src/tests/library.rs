use super::fixtures::{
    capture_test_env, ffmpeg_available, get, post_json, send, test_env,
    write_sidecar, TOKEN,
};
use super::sync_fixtures::seed_synced_episode;
use super::takes::capture_take;
use super::*;

#[tokio::test]
async fn episode_transcript_is_stored_and_read_back() {
    let env = test_env();
    let srt =
        "1\n00:00:00,500 --> 00:00:02,000\nこんにちは\n\n2\n00:00:03,000 --> \
         00:00:04,000\n元気ですか\n";
    let (status, body) = send(
        &env,
        post_json(
            "/v2/episode/transcript",
            serde_json::json!({ "episodeId": "netflix:12345",
                 "content": srt,
                 "format": "srt" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["ok"], true);

    // Written where episode_transcript() reads from (captureId =
    // safe(episodeId)).
    let path = env
        .state
        .config
        .library_dir
        .join(".episodes")
        .join("netflix_12345")
        .join("subtitles.srt");
    assert_eq!(std::fs::read_to_string(path).unwrap(), srt);

    // ...and the mine path's transcript reader picks it up.
    let lines =
        episode_transcript(&env.state.config.library_dir, "netflix:12345")
            .unwrap();
    assert_eq!(
        lines,
        vec!["こんにちは".to_string(), "元気ですか".to_string()]
    );
}

#[tokio::test]
async fn episode_transcript_rejects_empty_and_sanitizes_format() {
    let env = test_env();
    // Blank content → 400.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episode/transcript",
            serde_json::json!({ "episodeId": "x", "content": "  " }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // A hostile `format` can't escape the episode dir — it's coerced to srt.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episode/transcript",
            serde_json::json!({
                "episodeId": "y",
                "content": "1\n00:00:00,000 --> 00:00:01,000\nhi\n",
                "format": "../../evil"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(env
        .state
        .config
        .library_dir
        .join(".episodes/y/subtitles.srt")
        .exists());
}

#[test]
fn valid_id_accepts_flat_and_one_level_rejects_traversal() {
    // Accept: flat legacy ids and one-level `Show/Ep` subpaths.
    for ok in [
        "ep1",
        "Show/Ep",
        "ep-test",
        "ep_1",
        "My Show/Chapter 1",
        "呪術廻戦/第1話",
    ] {
        assert!(valid_id(ok), "expected valid: {ok:?}");
    }
    // Reject: traversal, absolute/trailing slashes, too-deep, dotfiles,
    // empties.
    for bad in [
        "",
        ".",
        "..",
        "../x",
        "a/..",
        "a/b/c",
        "/x",
        "x/",
        ".hidden",
        "Show/.hidden",
        "a\\b",
        "..\\x",
        "a/b/",
        "/",
        "//",
    ] {
        assert!(!valid_id(bad), "expected invalid: {bad:?}");
    }
}

#[test]
fn normalize_lang_collapses_track_variants_to_base() {
    assert_eq!(normalize_lang("ja"), "ja");
    assert_eq!(normalize_lang("ja-CC"), "ja");
    assert_eq!(normalize_lang("JA-CC"), "ja");
    assert_eq!(normalize_lang("es-419"), "es");
    assert_eq!(normalize_lang("xx_YY"), "xx");
    assert_eq!(normalize_lang(""), "");
}

// ── Episodes ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn episodes_lists_library_with_metadata() {
    let env = test_env();
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "hola mundo", 0, 1500), (1, "adios", 2000, 3000)],
    );
    write_sidecar(&env, "ep2", None, &[(0, "solo", 0, 900)]);

    let (status, body) = send(&env, get("/v2/episodes")).await;
    assert_eq!(status, StatusCode::OK);
    let eps = body["episodes"].as_array().unwrap();
    assert_eq!(eps.len(), 2);
    assert_eq!(eps[0]["id"], "ep1");
    assert_eq!(eps[0]["lineCount"], 2);
    assert_eq!(eps[0]["durationMs"], 3000);
    assert_eq!(eps[1]["lang"], serde_json::Value::Null);
    let (_, selected) = send(&env, get("/v2/episodes?id=ep2")).await;
    assert_eq!(selected["episodes"], serde_json::json!([eps[1]]));
    let (_, missing) = send(&env, get("/v2/episodes?id=absent")).await;
    assert_eq!(missing["episodes"], serde_json::json!([]));
}

#[tokio::test]
async fn recent_recordings_page_by_language_without_repeating_a_cue() {
    let env = test_env();
    for (id, lang) in [("A/one", "ja"), ("two", "ja"), ("three", "es")] {
        write_sidecar(&env, id, Some(lang), &[(0, "line", 0, 1000)]);
    }
    let route = "/v2/library/recent-episodes?lang=ja&limit=1";
    let (status, first) = send(&env, get(route)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["episodes"].as_array().unwrap().len(), 1);
    let after = first["next"].as_str().unwrap();
    let cursor: String = after.bytes().map(|b| format!("%{b:02X}")).collect();
    let (_, second) = send(&env, get(&format!("{route}&after={cursor}"))).await;
    assert_ne!(first["episodes"][0]["id"], second["episodes"][0]["id"]);
    assert_eq!(second["episodes"][0]["lang"], "ja");
    assert!(second["next"].is_null());
}

#[tokio::test]
async fn episodes_lists_both_subfolder_and_flat_legacy_ids() {
    let env = test_env();
    // Flat legacy episode at the library root…
    write_sidecar(&env, "legacy-ep", Some("xx"), &[(0, "hola", 0, 1000)]);
    // …and two captured episodes nested under per-show folders.
    write_sidecar(
        &env,
        "My Show/Chapter One",
        Some("xx"),
        &[(0, "uno", 0, 1500), (1, "dos", 1500, 3300)],
    );
    write_sidecar(&env, "Other Show/Pilot", None, &[(0, "tres", 0, 700)]);

    let (status, body) = send(&env, get("/v2/episodes")).await;
    assert_eq!(status, StatusCode::OK);
    let eps = body["episodes"].as_array().unwrap();
    let ids: Vec<&str> =
        eps.iter().map(|e| e["id"].as_str().unwrap()).collect();
    // Sorted by id; subfolder ids are the relative `<show>/<ep>` path.
    assert_eq!(
        ids,
        vec!["My Show/Chapter One", "Other Show/Pilot", "legacy-ep"]
    );

    let chapter = eps
        .iter()
        .find(|e| e["id"] == "My Show/Chapter One")
        .unwrap();
    assert_eq!(chapter["lineCount"], 2);
    assert_eq!(chapter["durationMs"], 3300);
}

#[tokio::test]
async fn synthesis_and_audio_resolve_a_subfolder_id() {
    let env = test_env();
    // A captured episode lives under `<library>/<show>/<ep>.*`.
    write_sidecar(
        &env,
        "My Show/Chapter One",
        Some("xx"),
        &[(0, "kotoba mono", 0, 2000)],
    );
    std::fs::write(env.state.audio_path("My Show/Chapter One"), b"0123456789")
        .unwrap();

    // The slash inside the id is sent percent-encoded (`%2F`) so it stays one
    // path segment for `{id}` to capture; axum decodes it back to "My Show/
    // Chapter One" in the Path extractor. Spaces are `%20`.
    let (status, body) = send(
        &env,
        get("/v2/episodes/My%20Show%2FChapter%20One/synthesis"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "synthesis body: {body}");
    assert_eq!(body["episodeId"], "My Show/Chapter One");
    assert_eq!(body["new"].as_array().unwrap().len(), 2); // kotoba mono

    // audio serves the nested file, with Range support.
    let (status, _) =
        send(&env, get("/v2/episodes/My%20Show%2FChapter%20One/audio")).await;
    assert_eq!(status, StatusCode::OK);

    let ranged = Request::builder()
        .uri("/v2/episodes/My%20Show%2FChapter%20One/audio")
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
    assert_eq!(&bytes[..], b"0123");
}

#[tokio::test]
async fn get_episode_returns_sidecar_and_404s_unknown() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola", 0, 1000)]);

    let (status, body) = send(&env, get("/v2/episodes/ep1")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lines"][0]["text"], "hola");

    let (status, _) = send(&env, get("/v2/episodes/nope")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn audio_serves_ranges() {
    let env = test_env();
    std::fs::write(env.state.audio_path("ep1"), b"0123456789").unwrap();

    let (status, _) = send(&env, get("/v2/episodes/ep1/audio")).await;
    assert_eq!(status, StatusCode::OK);

    let ranged = Request::builder()
        .uri("/v2/episodes/ep1/audio")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::RANGE, "bytes=0-3")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone())
        .oneshot(ranged)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    // audio/mp4, NOT the extension-guessed audio/m4a — WebKit/AVFoundation
    // rejects the latter (the desktop webview's player broke on it).
    assert_eq!(
        res.headers().get(header::CONTENT_TYPE).unwrap(),
        "audio/mp4"
    );
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"0123");
}

// ── Events ───────────────────────────────────────────────────────────────

#[tokio::test]
async fn episode_lang_tag_updates_sidecar_durably() {
    let env = test_env();
    write_sidecar(&env, "ep-null", None, &[(0, "hola mundo", 0, 1000)]);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/episodes/ep-null/lang",
            serde_json::json!({ "lang": "ES" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["lang"], "es"); // normalized lowercase

    let (_, listed) = send(&env, get("/v2/episodes")).await;
    assert_eq!(listed["episodes"][0]["lang"], "es");

    // Garbage lang / unknown episode → 4xx.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episodes/ep-null/lang",
            serde_json::json!({ "lang": "e s!" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &env,
        post_json(
            "/v2/episodes/nope/lang",
            serde_json::json!({ "lang": "es" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// ── Audio sync surface (sync-manifest / subtitles / delete) ───────────────

#[tokio::test]
async fn subtitles_route_serves_the_raw_track() {
    let env = test_env();
    seed_synced_episode(&env, "netflix:subs-ep", "subs_cap", "SubsShow", "Ep1");

    let res = build_router(env.state.clone())
        .oneshot(get("/v2/episodes/SubsShow%2FEp1/subtitles"))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers()[header::CONTENT_TYPE].to_str().unwrap(),
        "text/plain; charset=utf-8"
    );
    let body = res.into_body().collect().await.unwrap().to_bytes();
    assert!(String::from_utf8_lossy(&body)
        .contains("00:00:00,000 --> 00:00:01,000"));

    // Flat ingests have no preserved subtitle track.
    write_sidecar(&env, "flat-ep", None, &[(0, "hola", 0, 1000)]);
    let (status, _) = send(&env, get("/v2/episodes/flat-ep/subtitles")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn subtitles_route_reads_the_same_finalized_library_source_as_audio() {
    let primary = test_env();
    let secondary = test_env();
    seed_synced_episode(
        &secondary,
        "netflix:secondary",
        "secondary_cap",
        "Shared",
        "Ep1",
    );
    std::fs::write(
        primary
            .state
            .config
            .library_dir
            .join(".library-sources.json"),
        serde_json::to_vec(&vec![&secondary.state.config.library_dir]).unwrap(),
    )
    .unwrap();
    let response = build_router(primary.state.clone())
        .oneshot(get("/v2/episodes/Shared%2FEp1/subtitles"))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert!(String::from_utf8_lossy(&body).contains("hi"));
    assert!(!primary
        .state
        .config
        .library_dir
        .join(".episodes/secondary_cap")
        .exists());
}

/// The show identity must survive the take store's deletion (audio sync
/// uploads then deletes local takes): `rebuild_deliverable` stamps
/// show/showId into the sidecar, and the listing falls back to it — so a
/// renamed show never splits into two groups just because the older
/// episodes' stores are gone.
#[tokio::test]
async fn listing_keeps_show_identity_after_the_take_store_is_gone() {
    if !ffmpeg_available() {
        eprintln!("skipping show-identity test: ffmpeg not on PATH");
        return;
    }
    let env = capture_test_env();
    let subs = "1\n00:00:00,500 --> 00:00:01,500\nhola\n";
    let b = capture_take(
        &env,
        "netflix:sid-ep",
        "Stamp Show",
        Some("netflix:80209013"),
        "Ep",
        0,
        2,
        subs,
    )
    .await;
    assert_eq!(b["episodeId"], "Stamp Show/Ep");

    let find = |listing: &serde_json::Value| -> serde_json::Value {
        listing["episodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "Stamp Show/Ep")
            .unwrap()
            .clone()
    };
    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let ep = find(&listing);
    assert_eq!(ep["show"], "Stamp Show");
    assert_eq!(ep["showId"], "netflix:80209013");

    // Simulate the post-sync state: the take store is gone, only the
    // deliverable (audio + sidecar) remains.
    let store = episode_store::EpisodeStore::find_by_library_id(
        &env.state.config.library_dir,
        "Stamp Show/Ep",
    )
    .unwrap()
    .unwrap();
    std::fs::remove_dir_all(
        env.state
            .config
            .library_dir
            .join(".episodes")
            .join(store.capture_id()),
    )
    .unwrap();

    let (_, listing) = send(&env, get("/v2/episodes")).await;
    let ep = find(&listing);
    assert_eq!(
        ep["show"], "Stamp Show",
        "sidecar fallback keeps the verbatim show"
    );
    assert_eq!(
        ep["showId"], "netflix:80209013",
        "sidecar fallback keeps the stable id"
    );
    assert_eq!(
        ep["takeCount"], 1,
        "store-less episode lists as a single take"
    );
}

// ── Orphan sweep (auto-finish abandoned captures) ────────────────────────
