use super::fixtures::{
    add_key, app_with_subs, fetch_body, inert_subs, post, send, SRT,
};
use super::*;

#[tokio::test]
async fn parse_subtitles_processes_an_uploaded_file() {
    let app = app_with_subs(inert_subs());
    let body = json!({ "lang": "es",
         "episodeNumber": 5,
         "fileName": "ep5.srt",
         "content": SRT });
    let (status, payload) =
        send(&app, post("/v2/shows/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");
    assert_eq!(payload["episodeNumber"], 5);
    assert_eq!(payload["tokenCount"], 7);
    assert_eq!(payload["subtitleFileName"], "ep5.srt");
}

#[tokio::test]
async fn parse_subtitles_scrubs_cc_noise_and_tallies_capitalization() {
    // Closed-caption furniture — bracketed sound descriptions, bracketed
    // speaker attributions, ALL-CAPS speaker labels — is not dialogue and
    // must not enter the corpus. Real words keep a mid-cue capitalization
    // tally so the simulation can spot character names it never met before.
    let app = app_with_subs(inert_subs());
    let srt =
        "1\n00:00:01,000 --> 00:00:03,000\n[risas] LUPE: Hola, Lupe canta\n\n\
               2\n00:00:05,000 --> 00:00:06,500\n(SUSPIRA) Vamos con Lupe\n";
    let body = json!({ "lang": "es",
         "episodeNumber": 1,
         "fileName": "e1.srt",
         "content": srt });
    let (status, payload) =
        send(&app, post("/v2/shows/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");

    let lemmas: Vec<&str> = payload["lemmaCounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["lemma"].as_str().unwrap())
        .collect();
    assert!(
        !lemmas.contains(&"risa"),
        "[risas] is an annotation, not dialogue: {lemmas:?}"
    );
    assert!(!lemmas.contains(&"suspirar"), "(SUSPIRA) too: {lemmas:?}");
    assert!(
        lemmas.contains(&"cantar"),
        "the actual dialogue survives: {lemmas:?}"
    );

    let lupe = payload["lemmaCounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["lemma"] == "lupe")
        .expect("lupe spoken twice in dialogue");
    // Both dialogue occurrences sit mid-cue and capitalized — the shape of a
    // name. (The LUPE: label was scrubbed and never counted.)
    assert_eq!(lupe["count"], 2, "{lupe}");
    assert_eq!(lupe["midCueCount"], 2, "{lupe}");
    assert_eq!(lupe["midCueUpper"], 2, "{lupe}");

    // tokenCount counts the SCRUBBED text: cue 1 'Hola, Lupe canta' (3) +
    // cue 2 'Vamos con Lupe' (3).
    assert_eq!(payload["tokenCount"], 6, "{payload}");
}

#[tokio::test]
async fn parse_subtitles_rejects_garbage_and_empty_files() {
    let app = app_with_subs(inert_subs());
    for content in [
        "1\n00:00:oops --> 00:00:02,000\nBad\n",
        "",
        "just some prose\n",
    ] {
        let body = json!({ "lang": "es",
             "episodeNumber": 1,
             "fileName": "x.srt",
             "content": content });
        let (status, res) =
            send(&app, post("/v2/shows/parse-subtitles", body)).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "content {content:?} → {res}"
        );
    }
}

// ── subtitle upload cache ────────────────────────────────────────────────
//
// Uploads carrying their episode identity (tmdbId + seasonNumber) are cached
// raw, per user, and answer episode-subtitles BEFORE OpenSubtitles is tried —
// a re-run never re-prompts for a file already provided and never spends
// quota on it. OpenSubtitles downloads themselves stay uncached (decided in
// the SV-30 plan; key rotation is the quota mitigation).

fn post_as(user: &str, uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer dev:{user}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

/// An upload for the same episode `fetch_body()` asks for.
fn upload_body(content: &str) -> serde_json::Value {
    json!({
        "lang": "es",
             "episodeNumber": 3,
             "fileName": "ep3.srt",
             "content": content,
        "tmdbId": 70523, "seasonNumber": 1
    })
}

#[tokio::test]
async fn uploaded_subtitles_are_cached_and_served_without_any_key() {
    let subs = Arc::new(FakeOpenSubtitles::new());
    let app = app_with_subs(subs.clone());

    let (status, payload) =
        send(&app, post("/v2/shows/parse-subtitles", upload_body(SRT))).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");
    assert_eq!(payload["source"], "upload");

    // A re-run re-requests the episode: the cached upload answers even with
    // no OpenSubtitles key configured (no 412), and the provider is never hit.
    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["source"], "upload");
    assert_eq!(body["tokenCount"], 7);
    assert_eq!(body["subtitleFileName"], "ep3.srt");
    assert!(
        subs.calls().is_empty(),
        "a cache hit must not touch OpenSubtitles"
    );
}

#[tokio::test]
async fn cached_upload_wins_over_a_configured_key() {
    let subs = Arc::new(FakeOpenSubtitles::new().with_episode(
        70523,
        1,
        3,
        FakeOutcome::Content(SRT.into()),
    ));
    let app = app_with_subs(subs.clone());
    add_key(&app, "key1").await;
    let user_file = "1\n00:00:01,000 --> 00:00:02,000\nHola\n";
    let (status, _) = send(
        &app,
        post("/v2/shows/parse-subtitles", upload_body(user_file)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["source"], "upload");
    assert_eq!(
        body["tokenCount"], 1,
        "the user's file answers, not the provider's"
    );
    assert!(subs.calls().is_empty(), "upload-first: quota untouched");
}

#[tokio::test]
async fn reupload_replaces_the_cached_file() {
    let app = app_with_subs(inert_subs());
    send(&app, post("/v2/shows/parse-subtitles", upload_body(SRT))).await;

    let fixed = "1\n00:00:01,000 --> 00:00:02,000\nHola mundo\n";
    let mut body = upload_body(fixed);
    body["fileName"] = json!("ep3-fixed.srt");
    let (status, _) = send(&app, post("/v2/shows/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK);

    let (_, fetched) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(
        fetched["tokenCount"], 2,
        "the replacement answers: {fetched}"
    );
    assert_eq!(fetched["subtitleFileName"], "ep3-fixed.srt");
}

#[tokio::test]
async fn cached_uploads_are_scoped_to_user_and_episode_identity() {
    let app = app_with_subs(inert_subs());
    send(&app, post("/v2/shows/parse-subtitles", upload_body(SRT))).await;

    // Another user shares nothing — with no key and no cache of their own,
    // the same request answers 412.
    let (status, _) = send(
        &app,
        post_as("mallory", "/v2/shows/episode-subtitles", fetch_body()),
    )
    .await;
    assert_eq!(status, StatusCode::PRECONDITION_FAILED, "cache is per-user");

    // A different episode of the same season is a miss too.
    let mut other_ep = fetch_body();
    other_ep["episodeNumber"] = json!(4);
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", other_ep)).await;
    assert_eq!(
        status,
        StatusCode::PRECONDITION_FAILED,
        "identity includes the episode"
    );
}

#[tokio::test]
async fn upload_without_show_identity_parses_but_caches_nothing() {
    let app = app_with_subs(inert_subs());
    // The pre-cache contract (no tmdbId/seasonNumber) still parses fine…
    let body = json!({ "lang": "es",
         "episodeNumber": 3,
         "fileName": "ep3.srt",
         "content": SRT });
    let (status, payload) =
        send(&app, post("/v2/shows/parse-subtitles", body)).await;
    assert_eq!(status, StatusCode::OK, "body: {payload}");
    assert_eq!(payload["source"], "upload");
    assert_eq!(payload["tokenCount"], 7);

    // …but nothing was stored to serve later.
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::PRECONDITION_FAILED);
}

// ── /v2/media/* namespace (SV-48) ───────────────────────────────────────
