use super::fixtures::{app, post, send};
use super::*;

pub(super) fn gloss_line(line: &str, words: &[&str]) -> Request<Body> {
    post(
        "/v2/gloss",
        serde_json::json!({ "lang": "es",
             "glossLang": "en",
             "line": line,
             "words": words }),
    )
}

/// The bug this endpoint exists to kill. The extension keyed its known-word set
/// by lowercased SURFACE while the cloud keys proficiency by LEMMA, so every
/// conjugation missed the lookup and stayed labelled forever: `saber` read 100%
/// recall on the words page while `sabía` still carried a gloss on screen.
///
/// Deciding server-side, where the lemmatizer lives, is the whole fix.
#[tokio::test]
async fn a_known_lemma_suppresses_the_gloss_of_its_conjugations() {
    let app = app();
    send(
        &app,
        post(
            "/v2/words/mark-known",
            serde_json::json!({"lang":"es","lemma":"saber"}),
        ),
    )
    .await;

    let (status, body) =
        send(&app, gloss_line("Yo no sabía nada de eso.", &["sabía"])).await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    let word = &body["words"][0];
    assert_eq!(word["word"], "sabía", "the surface is echoed back: {body}");
    assert_eq!(
        word["lemma"], "saber",
        "the surface must resolve to its lemma: {body}"
    );
    assert_eq!(
        word["skip"], "known",
        "a known lemma must suppress its conjugation: {body}"
    );
}

/// A language written without spaces cannot be split by the client: on
/// non-letters, `すみません、パスポートを見せてください。` is two "words",
/// neither a token, both `untokenized`. Omitting `words` lets the analyzer
/// segment, so what comes back is a token the rest of savi can match.
#[tokio::test]
async fn without_words_the_server_segments_the_line() {
    let app = app();
    let (status, body) = send(
        &app,
        post(
            "/v2/gloss",
            serde_json::json!({ "lang": "ja", "glossLang": "en",
                "line": "すみません、パスポートを見せてください。" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let words: Vec<&str> = body["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["word"].as_str().unwrap())
        .collect();
    assert!(words.contains(&"パスポート"), "a real token: {body}");
    assert!(!words.contains(&"、"), "punctuation is not a word: {body}");
    assert!(
        words.iter().all(|w| w.chars().count() < 10),
        "no whole clauses: {body}"
    );
    let see = body["words"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["word"] == "見せ")
        .unwrap_or_else(|| panic!("見せ is a token: {body}"));
    assert_eq!(see["lemma"], "見せる", "and it lemmatizes: {body}");
}

/// The other half of the same surface-vs-lemma gap. savi-core drops a token
/// whose LEMMA is a function word, so `estuvieron` can never enter review — yet
/// the extension, seeing only surfaces, labelled it forever. It papered over
/// this with a hand-generated SPANISH_AUXILIARY_FORMS list that had to be kept
/// in sync by hand. The server knows the lemma, so it can just say so.
#[tokio::test]
async fn a_conjugation_of_a_function_word_is_never_glossed() {
    let app = app();

    let (status, body) = send(
        &app,
        gloss_line("Estuvieron aquí toda la tarde.", &["estuvieron"]),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    let word = &body["words"][0];
    assert_eq!(
        word["skip"], "function-word",
        "an auxiliary conjugation is unreviewable: {body}"
    );
}

/// A language savi has no analyzer for must say so PER REQUEST, not hide
/// behind per-word noise. Founder report (2026-08-11): a stale "fr" target
/// language — switched to FR and back in the app, with the old value cached in
/// a running extension — glossed half an episode as all-"untokenized". Seven
/// ordinary Spanish words "untokenized" told nobody anything; "no-analyzer"
/// names the one condition that was actually true.
///
/// The example language moved from `fr` to `ko` in 0.47.0, when SV-33 gave
/// French an analyzer and the original premise stopped being true. Korean is
/// selectable in the app and deliberately un-analyzed, so it is the honest
/// stand-in — and the scenario is unchanged: a cached language that does not
/// match the line, which is exactly the shape of the founder's bug.
#[tokio::test]
async fn an_unsupported_language_reports_no_analyzer_not_untokenized() {
    let app = app();

    let (status, body) = send(
        &app,
        post(
            "/v2/gloss",
            serde_json::json!({
                "lang": "ko", "glossLang": "en",
                "line": "No sé qué pasa, Flor.\nSiento que Ramiro se aleja, \
                     cada vez más.",
                "words": ["sé",
                     "pasa",
                     "siento",
                     "aleja",
                     "cada",
                     "vez",
                     "más"],
            }),
        ),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    let words = body["words"].as_array().unwrap();
    assert_eq!(words.len(), 7);
    for w in words {
        assert_eq!(
            w["skip"], "no-analyzer",
            "every word carries the request-level verdict: {body}"
        );
    }
}

/// The other half of the no-analyzer verdict: a language savi DOES analyze must
/// never report it.
///
/// This is the assertion that would have caught the rebase gap. When SV-33
/// added French and German, the existing no-analyzer test still used `fr` as
/// its unsupported example — so it failed loudly, but only because something
/// asserted the negative. Nothing asserted the positive, and a cloud built
/// without the `fr`/`de` features would have glossed both languages as
/// all-"no-analyzer" with a fully green suite.
#[tokio::test]
async fn french_and_german_have_analyzers() {
    let app = app();

    for (lang, line, words) in [
        (
            "fr",
            "Je ne sais pas ce qui se passe.",
            vec!["sais", "passe"],
        ),
        (
            "de",
            "Ich habe das Buch im Haus gelesen.",
            vec!["buch", "haus", "gelesen"],
        ),
    ] {
        let (status, body) = send(
            &app,
            post(
                "/v2/gloss",
                serde_json::json!({ "lang": lang,
                     "glossLang": "en",
                     "line": line,
                     "words": words }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{lang} body: {body}");
        for w in body["words"].as_array().unwrap() {
            assert_ne!(w["skip"], "no-analyzer", "{lang} has an analyzer: {w}");
            assert!(w["lemma"].is_string(), "{lang} resolved a lemma: {w}");
        }
    }
}

/// The same line in its own language decides normally — the exact cue from the
/// founder's episode, newline and proper nouns included. Guards the analyzer
/// and the lookup keying against each word the extension actually sent.
#[tokio::test]
async fn the_watched_line_resolves_every_candidate_in_spanish() {
    let app = app();

    let (status, body) = send(
        &app,
        gloss_line(
            "No sé qué pasa, Flor.\nSiento que Ramiro se aleja, cada vez más.",
            &["sé", "pasa", "siento", "aleja", "cada", "vez", "más"],
        ),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    for w in body["words"].as_array().unwrap() {
        assert_ne!(
            w["skip"], "untokenized",
            "every candidate is a token of its own line: {w}"
        );
        assert_ne!(w["skip"], "no-analyzer", "Spanish has an analyzer: {w}");
    }
}

/// An unknown content word is NOT skipped — it is the case that must still get
/// a label. (This test app has no AI provider configured, so no `gloss` text
/// comes back; the decision must be independent of the translation succeeding,
/// or a provider outage would silently mark every word known.)
#[tokio::test]
async fn an_untracked_content_word_is_not_skipped() {
    let app = app();

    let (status, body) =
        send(&app, gloss_line("El pañuelo está sucio.", &["pañuelo"])).await;

    assert_eq!(status, StatusCode::OK, "body: {body}");
    let word = &body["words"][0];
    assert_eq!(word["lemma"], "pañuelo", "body: {body}");
    assert!(
        word["skip"].is_null(),
        "an untracked word must stay glossable: {body}"
    );
}
