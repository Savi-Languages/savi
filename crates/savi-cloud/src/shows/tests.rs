use super::*;

#[test]
fn parses_a_tmdb_tv_search_payload() {
    let body = serde_json::json!({
        "results": [
            { "id": 70523, "name": "Dark", "first_air_date": "2017-12-01",
              "poster_path": "/dark.jpg" },
            { "name": "no id, skipped" }
        ]
    });
    let hits = parse_search(&body);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].tmdb_id, 70523);
    assert_eq!(hits[0].year, Some(2017));
}

#[test]
fn parses_a_tmdb_show_detail() {
    let body = serde_json::json!({
        "id": 70523, "name": "Dark", "first_air_date": "2017-12-01",
        "poster_path": "/dark.jpg", "vote_average": 8.4,
        "genres": [{ "id": 18, "name": "Drama" },
             { "id": 10765, "name": "Sci-Fi & Fantasy" }],
        "number_of_seasons": 3
    });
    let detail = parse_detail(&body).unwrap();
    assert_eq!(detail.rating, Some(8.4));
    assert_eq!(
        detail.genres,
        vec!["Drama".to_string(), "Sci-Fi & Fantasy".to_string()]
    );
    assert_eq!(detail.season_count, 3);
    // A zero vote_average means "unrated", not "rated 0".
    let unrated =
        serde_json::json!({ "id": 1, "name": "X", "vote_average": 0.0 });
    assert_eq!(parse_detail(&unrated).unwrap().rating, None);
}

#[test]
fn parses_a_tmdb_season_with_missing_runtimes() {
    let body = serde_json::json!({
        "episodes": [
            { "episode_number": 1, "name": "Secrets", "runtime": 51 },
            { "episode_number": 2, "name": "Lies", "runtime": null }
        ]
    });
    let eps = parse_season(&body);
    assert_eq!(eps.len(), 2);
    assert_eq!(eps[0].runtime_minutes, Some(51.0));
    assert_eq!(eps[1].runtime_minutes, None);
}

#[test]
fn parses_catalog_aliases_season_labels_and_episode_dates() {
    let body = serde_json::json!({
        "id": 123, "name": "Catalog Title", "original_name": "原題",
        "alternative_titles": {"results": [{"title": "Netflix Alias"},
             {"iso_3166_1": "JP"}]},
        "seasons": [{"season_number": 3,
             "name": "Forest Arc",
             "episode_count": 11,
             "air_date": "2024-04-01"}]
    });
    let show = parse_detail(&body).unwrap();
    assert_eq!(show.aliases, vec!["原題", "Netflix Alias"]);
    assert_eq!(show.seasons[0].season_number, 3);
    assert_eq!(show.seasons[0].name, "Forest Arc");
    assert_eq!(show.seasons[0].air_date.as_deref(), Some("2024-04-01"));
    let episodes = parse_season(&serde_json::json!({"episodes": [
        {"episode_number": 1,
             "air_date": "2024-04-01"}, {"episode_number": 2,
             "air_date": null}
    ]}));
    assert_eq!(episodes[0].air_date.as_deref(), Some("2024-04-01"));
    assert_eq!(episodes[1].air_date, None);
}

// ── movies (SV-48) ────────────────────────────────────────────────────

#[test]
fn parses_a_tmdb_movie_search_payload() {
    // Movie field names differ from TV: `title` not `name`,
    // `release_date` not `first_air_date`.
    let body = serde_json::json!({
        "results": [
            { "id": 1417,
                 "title": "Pan's Labyrinth",
                 "release_date": "2006-05-27",
              "poster_path": "/pan.jpg" },
            { "title": "no id, skipped" }
        ]
    });
    let hits = parse_movie_search(&body);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].tmdb_id, 1417);
    assert_eq!(hits[0].title, "Pan's Labyrinth");
    assert_eq!(hits[0].year, Some(2006));
    assert_eq!(hits[0].poster_path, Some("/pan.jpg".to_string()));
}

#[test]
fn parses_a_tmdb_movie_detail() {
    let body = serde_json::json!({
        "id": 1417,
             "title": "Pan's Labyrinth",
             "release_date": "2006-05-27",
        "poster_path": "/pan.jpg", "vote_average": 7.7, "runtime": 118,
        "genres": [
            { "id": 18, "name": "Drama" },
            { "id": 14, "name": "Fantasy" },
            { "id": 10752, "name": "War" }
        ]
    });
    let detail = parse_movie_detail(&body).unwrap();
    assert_eq!(detail.tmdb_id, 1417);
    assert_eq!(detail.title, "Pan's Labyrinth");
    assert_eq!(detail.year, Some(2006));
    assert_eq!(detail.poster_path, Some("/pan.jpg".to_string()));
    assert_eq!(detail.rating, Some(7.7));
    assert_eq!(
        detail.genres,
        vec![
            "Drama".to_string(),
            "Fantasy".to_string(),
            "War".to_string()
        ]
    );
    assert_eq!(detail.runtime_minutes, Some(118.0));
}

#[test]
fn parses_a_tmdb_movie_detail_with_missing_runtime_and_poster() {
    // TMDB frequently omits both for less-cataloged films — the client,
    // not the server, substitutes an editable runtime default (same
    // posture as a missing episode runtime).
    let body = serde_json::json!({
        "id": 999, "title": "Obscure Film", "release_date": "2020-01-01",
        "vote_average": 0.0, "runtime": null,
        "genres": []
    });
    let detail = parse_movie_detail(&body).unwrap();
    assert_eq!(detail.runtime_minutes, None);
    assert_eq!(detail.poster_path, None);
    assert_eq!(
        detail.rating, None,
        "a zero vote_average means unrated, not rated 0"
    );
    assert!(detail.genres.is_empty());
}

#[test]
fn media_meta_state_forwards_movie_search_and_detail_to_the_provider() {
    let fake = FakeShowMeta::new()
        .with_movie_hits(
            "pan",
            vec![ShowHit {
                tmdb_id: 1417,
                title: "Pan's Labyrinth".into(),
                year: Some(2006),
                poster_path: Some("/pan.jpg".into()),
            }],
        )
        .with_movie(MovieDetail {
            tmdb_id: 1417,
            title: "Pan's Labyrinth".into(),
            year: Some(2006),
            poster_path: Some("/pan.jpg".into()),
            rating: Some(7.7),
            genres: vec!["Drama".into(), "Fantasy".into()],
            runtime_minutes: Some(118.0),
        });
    let state = MediaMetaState::from_parts("tok", Arc::new(fake));

    let hits = state.search_movie("pan").unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].tmdb_id, 1417);
    assert_eq!(hits[0].title, "Pan's Labyrinth");

    let detail = state.movie_detail(1417).unwrap();
    assert_eq!(detail.title, "Pan's Labyrinth");
    assert_eq!(detail.runtime_minutes, Some(118.0));

    // An un-scripted id is a clean NotFound, not a panic — same contract
    // as show_detail/season.
    assert!(matches!(state.movie_detail(999), Err(MetaError::NotFound)));

    // Movie hits are stored separately from TV hits under the same query
    // string — no cross-contamination between the two searches.
    assert!(
        state.search_tv("pan").unwrap().is_empty(),
        "movie search results must not leak into TV search"
    );
}

// ── sim_seed (SV-48 regression: Option<i32> vs. plain i32) ─────────────

#[test]
fn sim_seed_matches_the_pre_sv48_seed_for_a_tv_season() {
    // Before SV-48, sim_seed hashed a plain `i32` season_number
    // directly. If it now hashed `Option<i32>` as-is instead of the
    // unwrapped sentinel, every TV simulation from before this change
    // would get a DIFFERENT seed on its next re-run — Option::hash
    // writes a discriminant byte ahead of the value, so `Some(1).hash()`
    // != `1.hash()`. That would silently break "a same-day re-run over
    // unchanged data is byte-identical" for every pre-existing season.
    fn old_seed(user: &str, tmdb_id: i64, season_number: i32) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        (user, tmdb_id, season_number).hash(&mut hasher);
        hasher.finish()
    }
    assert_eq!(sim_seed("leon", 70523, Some(1)), old_seed("leon", 70523, 1));
    assert_eq!(sim_seed("leon", 70523, Some(0)), old_seed("leon", 70523, 0));
}

#[test]
fn sim_seed_for_a_movie_never_collides_with_a_real_tv_season() {
    // A movie's `None` folds to the sentinel `-1` — the same
    // `COALESCE(season_number, -1)` the store's identity index uses
    // (0020) — which is safe because TMDB season numbers are never
    // negative, so it can't collide with any real season's seed for the
    // same (user, tmdbId).
    let movie_seed = sim_seed("leon", 1417, None);
    for season in [0, 1, 2, 3, 10] {
        assert_ne!(movie_seed, sim_seed("leon", 1417, Some(season)));
    }
}
