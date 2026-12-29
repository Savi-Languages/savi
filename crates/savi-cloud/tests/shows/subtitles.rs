use super::fixtures::{
    add_key, app_with_subs, fetch_body, get, inert_subs, post, send, SRT,
};
use super::*;

#[tokio::test]
async fn episode_subtitles_without_a_key_is_412() {
    let app = app_with_subs(inert_subs());
    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::PRECONDITION_FAILED, "body: {body}");
}

#[tokio::test]
async fn episode_subtitles_not_found_is_404() {
    // nothing scripted = no subtitles
    let subs = Arc::new(FakeOpenSubtitles::new());
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn episode_subtitles_processes_spanish_cues() {
    let subs = Arc::new(FakeOpenSubtitles::new().with_episode(
        70523,
        1,
        3,
        FakeOutcome::Content(SRT.into()),
    ));
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;

    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["episodeNumber"], 3);
    assert_eq!(
        body["source"], "opensubtitles",
        "provenance travels with the payload"
    );
    assert_eq!(
        body["tokenCount"], 7,
        "raw whitespace tokens, function words included"
    );
    assert_eq!(body["speakingMs"], 3500, "cue durations, silences excluded");
    assert_eq!(body["cueCount"], 2);
    let counts: Vec<(String, u64)> = body["lemmaCounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            (
                c["lemma"].as_str().unwrap().to_string(),
                c["count"].as_u64().unwrap(),
            )
        })
        .collect();
    assert!(
        counts.iter().any(|(l, n)| l == "castillo" && *n == 2),
        "castillo appears twice: {counts:?}"
    );
}

#[tokio::test]
async fn episode_subtitles_rotates_to_the_next_key_on_quota() {
    let subs = Arc::new(
        FakeOpenSubtitles::new()
            .with_episode(70523, 1, 3, FakeOutcome::Content(SRT.into()))
            .with_quota_key("key1"),
    );
    let app = app_with_subs(subs.clone());
    add_key(&app, "key1").await;
    add_key(&app, "key2").await;

    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");

    let keys_tried: Vec<String> =
        subs.calls().into_iter().map(|(k, _)| k).collect();
    assert_eq!(
        keys_tried,
        vec!["key1".to_string(), "key2".to_string()],
        "oldest first, rotated"
    );

    // The exhausted key is marked until the next UTC midnight.
    let (_, listed) = send(&app, get("/v2/api-keys")).await;
    let keys = listed["keys"].as_array().unwrap();
    let k1 = keys.iter().find(|k| k["key"] == "key1").unwrap();
    let k2 = keys.iter().find(|k| k["key"] == "key2").unwrap();
    assert!(
        k1["exhaustedUntilMs"].as_i64().unwrap() > 0,
        "key1 marked: {k1}"
    );
    assert_eq!(k2["exhaustedUntilMs"], 0, "key2 untouched: {k2}");
}

#[tokio::test]
async fn episode_subtitles_answers_429_when_every_key_is_exhausted() {
    let subs = Arc::new(
        FakeOpenSubtitles::new()
            .with_episode(70523, 1, 3, FakeOutcome::Content(SRT.into()))
            .with_quota_key("key1"),
    );
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;

    let (status, body) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "body: {body}");

    // And the next call short-circuits on the stored exhaustion (no retry
    // before the reset instant).
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn episode_subtitles_upstream_failure_is_502_and_never_marks_the_key() {
    let subs = Arc::new(FakeOpenSubtitles::new().with_episode(
        70523,
        1,
        3,
        FakeOutcome::Fail("boom".into()),
    ));
    let app = app_with_subs(subs);
    add_key(&app, "key1").await;

    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", fetch_body())).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);

    let (_, listed) = send(&app, get("/v2/api-keys")).await;
    assert_eq!(
        listed["keys"][0]["exhaustedUntilMs"], 0,
        "a blip must not burn the key: {listed}"
    );
}

#[tokio::test]
async fn episode_subtitles_unknown_language_is_501() {
    let app = app_with_subs(inert_subs());
    add_key(&app, "key1").await;
    let body = json!({ "lang": "xx",
         "tmdbId": 70523,
         "seasonNumber": 1,
         "episodeNumber": 3 });
    let (status, _) =
        send(&app, post("/v2/shows/episode-subtitles", body)).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
}

// ── uploaded subtitles ───────────────────────────────────────────────────
