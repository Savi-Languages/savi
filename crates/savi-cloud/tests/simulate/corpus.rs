use super::fixtures::{app, req, send};
use super::*;

#[tokio::test]
async fn settle_period_matures_seeded_words_under_a_real_review_habit() {
    // The field-reported degenerate case: with any reviews/day > 0, gains
    // came out 0 because new words can't reach 21d stability inside the
    // viewing window. The 60-day settle continuation fixes it — the show
    // seeds the word, the following weeks' reviews mature it, and the
    // counterfactual (which never met it) can't claim it.
    let app = app();
    let body = json!({
        "lang": "es", "tmdbId": 555, "seasonNumber": 1,
        "title": "Nuevo Mundo", "posterUrl": null, "rating": null, "genres": [],
        "reviewsPerDay": 10.0, "viewMinutesPerDay": 60.0, "watchGlossed": true,
        "episodes": [{
            "episodeNumber": 1, "runtimeMinutes": 45.0,
            "tokenCount": 500, "speakingMs": 900000,
            "lemmaCounts": [{ "lemma": "oscuridad", "count": 3 }]
        }]
    });
    let (status, detail) =
        send(&app, req("POST", "/v2/shows/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    assert_eq!(detail["seededCount"], 1, "oscuridad is new: {detail}");
    assert_eq!(detail["simDays"], 1, "the viewing plan itself is one day");
    assert_eq!(
        detail["gainedCount"], 1,
        "settle reviews mature it: {detail}"
    );
}

#[tokio::test]
async fn corpus_proper_nouns_are_not_seeded_or_gained() {
    // Character names are the shape "capitalized nearly everywhere mid-cue".
    // The deck-history heuristic can't see words never captured, so the
    // simulation must judge them from the corpus's own tally — otherwise a
    // season 'teaches' its own cast list (the absurd off-list gains report).
    let app = app();
    let body = json!({
        "lang": "es", "tmdbId": 777, "seasonNumber": 1,
        "title": "Nombres", "posterUrl": null, "rating": null, "genres": [],
        "reviewsPerDay": 10.0, "viewMinutesPerDay": 60.0, "watchGlossed": true,
        "episodes": [{
            "episodeNumber": 1, "runtimeMinutes": 45.0,
            "tokenCount": 500, "speakingMs": 900000,
            "lemmaCounts": [
                { "lemma": "lupe",
                     "count": 12,
                     "midCueCount": 9,
                     "midCueUpper": 9 },
                { "lemma": "oscuridad",
                     "count": 3,
                     "midCueCount": 2,
                     "midCueUpper": 0 },
                // Capitalized mid-cue but only twice — too little evidence.
                { "lemma": "irupé",
                     "count": 2,
                     "midCueCount": 2,
                     "midCueUpper": 2 }
            ]
        }]
    });
    let (status, detail) =
        send(&app, req("POST", "/v2/shows/simulate", "leon", Some(body))).await;
    assert_eq!(status, StatusCode::OK, "body: {detail}");
    assert_eq!(
        detail["seededCount"], 2,
        "lupe is a name, not vocabulary: {detail}"
    );
    assert_eq!(
        detail["gainedCount"], 2,
        "gains follow the same exclusion: {detail}"
    );
}
