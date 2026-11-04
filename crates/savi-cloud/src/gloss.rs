//! `POST /v2/gloss` (SV-40) — the per-line glossing decision, made where the
//! lemmatizer lives.
//!
//! ## Why this endpoint exists
//!
//! The extension used to decide locally: fetch `/v2/words/{lang}/proficiency`
//! once per video bind, then for each subtitle line gloss any content word not
//! in that set. The set is keyed by **lemma**; the extension's key was the
//! lowercased **surface**. So every conjugation missed the lookup and was
//! labelled forever — `saber` read 100% recall on the words page while `sabía`
//! still carried a gloss on screen, and each new encounter of `sabía` only
//! pushed `saber` higher. The extension cannot fix this itself: lemmatization
//! is a ~500k-entry table plus ambiguity resolution, and a second copy would
//! drift from savi-core.
//!
//! Deciding here also retires the extension's hand-generated
//! `SPANISH_AUXILIARY_FORMS` list, which existed only to hide conjugations
//! whose LEMMA is a function word (`estuvieron` → `estar`) — unreviewable
//! words the surface-keyed client had no way to recognise.
//!
//! ## One call per line, not per word
//!
//! The line is the unit: the client sends its content words together and gets
//! every decision back at once. That is FEWER round trips than the old design
//! (one bulk proficiency fetch + one translate per unknown word), and it hands
//! the translator the full line as context for free.
//!
//! The decision is independent of the translation succeeding — a provider
//! outage yields labels-less words, never silently "known" ones.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::State;
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::AppState;

/// Fallback when the user has never set `review.glossThreshold`. Mirrors the
/// extension's `DEFAULT_GLOSS_THRESHOLD`; see the endpoint doc for why it sits
/// below FSRS's 0.9 retention convention.
pub const DEFAULT_GLOSS_THRESHOLD: f64 = 0.8;

/// A line's worth of glossing work. `words` is what the client actually wants
/// decided — it has already dropped punctuation and (for Spanish) mid-sentence
/// capitalised words it reads as proper nouns, which only it can judge, since
/// only it knows where the sentence started.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlossBody {
    /// The learning language the line is in.
    pub lang: String,
    /// The language to gloss INTO (the learner's known language).
    pub gloss_lang: String,
    /// The full subtitle line — translation context, and what the words are
    /// lemmatized within.
    pub line: String,
    /// The surfaces to decide, in display order.
    ///
    /// **Absent ⇒ the server segments the line itself** and decides every
    /// token its analyzer finds, echoing each surface. That is the only road
    /// for a language written without spaces: a client splitting Japanese on
    /// non-letters sends whole clauses (`すみません、パスポートを見せて
    /// ください。` → two "words"), none of which is a token, so every one came
    /// back `untokenized` and the scene's word counter sat at 0. A second
    /// segmenter on the client would drift from savi-core's; this one cannot.
    #[serde(default)]
    pub words: Option<Vec<String>>,
}

/// Why a word got no label. Absent ⇒ it is glossable and `gloss` carries the
/// label (or is absent when every translation provider failed).
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum GlossSkip {
    /// Proficiency ≥ the user's threshold — the learner knows it.
    Known,
    /// Its LEMMA is a function word, so savi-core drops it and it can never
    /// enter review. Labelling it forever would be a dead end.
    FunctionWord,
    /// The token isn't a word of the analyzed line at all.
    Untokenized,
    /// savi has no analyzer for the REQUESTED LANGUAGE — nothing on this line
    /// (or any line) can be decided. Split out of `untokenized` after a stale
    /// "fr" target language glossed half an episode as all-"untokenized"
    /// (2026-08-11): a whole-request condition reported per-word looked like
    /// per-word noise, and the one string that named the real problem was
    /// never sent.
    NoAnalyzer,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlossWord {
    /// The surface as sent, echoed so the client can match without ordering
    /// assumptions.
    pub word: String,
    /// The dictionary form the surface resolved to — the key everything else
    /// in savi is stored under. Absent when the word could not be analyzed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lemma: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip: Option<GlossSkip>,
    /// Current recall probability of the lemma, `[0, 1]`. Present whenever a
    /// lemma resolved (0.0 for an untracked word), so the client can surface
    /// "why is this glossed?" without a second call.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proficiency: Option<f64>,
    /// The label to render. Absent when skipped, or when translation failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gloss: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlossResponse {
    pub words: Vec<GlossWord>,
    /// The threshold applied, echoed so the client can explain the decision
    /// (and so it no longer needs its own `/v2/settings` round trip).
    pub threshold: f64,
    pub generated_at: i64,
}

/// The user's `review.glossThreshold`, or [`DEFAULT_GLOSS_THRESHOLD`].
/// Out-of-range values are ignored rather than honoured: a stored `0` would
/// gloss nothing and a stored `1` would gloss everything, and in both cases
/// the user would have no idea why.
async fn gloss_threshold(state: &Arc<AppState>, user: &str) -> f64 {
    let Ok(settings) = state.store.settings(user).await else {
        return DEFAULT_GLOSS_THRESHOLD;
    };
    settings
        .get("review")
        .and_then(|row| row.value.get("glossThreshold"))
        .and_then(|v| v.as_f64())
        .filter(|v| *v > 0.0 && *v < 1.0)
        .unwrap_or(DEFAULT_GLOSS_THRESHOLD)
}

/// The words of a line as its analyzer split it, for a request that sent
/// none: every surface in display order, once each (the response is keyed by
/// surface), without the symbols and whitespace a learner cannot tap.
fn segment(tokens: &[savi_core::analyzer::AnalyzedToken]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    tokens
        .iter()
        .filter(|t| t.pos != "記号")
        .map(|t| t.surface.trim())
        .filter(|s| s.chars().any(char::is_alphanumeric))
        .filter(|s| seen.insert(s.to_lowercase()))
        .map(str::to_string)
        .collect()
}

/// `POST /v2/gloss` — lemmatize a line's words, decide each against the
/// learner's proficiency, and translate the survivors.
pub async fn post_gloss(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<GlossBody>,
) -> ApiResult<Json<GlossResponse>> {
    if body.lang.trim().is_empty() {
        return Err(ApiError::bad_request("lang is required"));
    }
    if body.gloss_lang.trim().is_empty() {
        return Err(ApiError::bad_request("glossLang is required"));
    }
    // A line with no words to decide is a client bug, not an error worth
    // failing on — answer with an empty decision set.
    if body.words.as_ref().is_some_and(Vec::is_empty) {
        return Ok(Json(GlossResponse {
            words: Vec::new(),
            threshold: gloss_threshold(&state, &user).await,
            generated_at: savi_core::event::now_ms(),
        }));
    }

    let lang = crate::routes::base_lang(&body.lang);
    let threshold = gloss_threshold(&state, &user).await;
    let now = savi_core::event::now_ms();

    // No analyzer for the language ⇒ say exactly that, for every word, and
    // skip the projection fold entirely. This is a whole-request verdict
    // ("fr" isn't supported, or a stale language setting), not a property of
    // any word — reporting it as `untokenized` once cost half an episode of
    // silent unglossed lines before anyone could see why.
    let Some(analyzer) = state.analyzers.get(&lang) else {
        return Ok(Json(GlossResponse {
            words: body
                .words
                .iter()
                .flatten()
                .map(|word| GlossWord {
                    word: word.clone(),
                    lemma: None,
                    skip: Some(GlossSkip::NoAnalyzer),
                    proficiency: None,
                    gloss: None,
                })
                .collect(),
            threshold,
            generated_at: now,
        }));
    };

    // Analyze the LINE, not each word alone: an analyzer that uses context
    // (Japanese) needs it, and it costs one pass instead of N.
    let tokens = analyzer.analyze(&body.line);
    let words = match &body.words {
        Some(words) => words.clone(),
        None => segment(&tokens),
    };
    let mut analyzed: HashMap<String, (String, bool)> = tokens
        .iter()
        .map(|t| {
            let reportable = t.is_reportable();
            (t.surface.to_lowercase(), (t.lemma.clone(), reportable))
        })
        .collect();
    if lang == "ja" {
        // Clients may send 食べない as a word while IPADIC emits 食べ + ない.
        // Join only actual adjacent source tokens, never substring/stem guesses
        // or two lexical words (食べ物 must keep its own identity).
        for start in 0..tokens.len() {
            if !tokens[start].is_reportable() {
                continue;
            }
            let mut surface = tokens[start].surface.clone();
            for next in tokens.iter().skip(start + 1).take(7) {
                if next.pos != "助動詞"
                    && !(next.pos == "助詞"
                        && matches!(next.surface.as_str(), "て" | "で"))
                {
                    break;
                }
                surface.push_str(&next.surface);
                if body.line.contains(&surface) {
                    analyzed
                        .entry(surface.to_lowercase())
                        .or_insert_with(|| (tokens[start].lemma.clone(), true));
                }
            }
        }
    }

    // Both Level-2 signals, from ONE cached fold (SV-26 — this endpoint is
    // called per subtitle line, so re-folding the history here would be ~900
    // full replays an episode). They are genuinely different questions and a
    // word can pass either:
    //   * proficiency — the SV-20 reviewer's momentary recall probability;
    //   * the `known` BUCKET — an explicit `marked_known` tap or a mature Anki
    //     import, which the FSRS deck never sees.
    // Consulting only proficiency would re-gloss every word the learner had
    // deliberately marked known (their proficiency is 0.0 — nothing scheduled
    // it), which is the same "labelled forever with no way out" failure this
    // endpoint exists to end.
    //
    // Retrievability is computed HERE, at this request's `now`, rather than
    // cached — it decays continuously, so only the FSRS state beneath it is
    // safe to hold.
    let projections = crate::routes::projections(&state, &user, &lang).await?;
    let proficiency =
        savi_core::review::proficiency_map(&projections.deck, now);
    let aggs = &projections.aggs;

    let mut out = Vec::with_capacity(words.len());
    for word in &words {
        let key = word.to_lowercase();
        let Some((lemma, reportable)) = analyzed.get(&key).cloned() else {
            out.push(GlossWord {
                word: word.clone(),
                lemma: None,
                skip: Some(GlossSkip::Untokenized),
                proficiency: None,
                gloss: None,
            });
            continue;
        };
        if !reportable {
            out.push(GlossWord {
                word: word.clone(),
                lemma: Some(lemma),
                skip: Some(GlossSkip::FunctionWord),
                proficiency: None,
                gloss: None,
            });
            continue;
        }
        let p = proficiency.get(&lemma).copied().unwrap_or(0.0);
        // Classified per lemma rather than over the whole vocabulary: a line
        // asks about ~10 words, not the user's entire deck.
        let marked_known = aggs.get(&lemma).and_then(|a| a.bucket())
            == Some(savi_core::vocab::Bucket::Known);
        // MEANING GATE. Retrievability describes a memory's decay — and a
        // form-meaning memory that was never formed has nothing to decay.
        //
        // Founder report: `arreglar`, `iglesia`, `pastor`, `cortar`, `metió` —
        // all unglossed, all incomprehensible, all heard minutes earlier with
        // no translation ever shown. A bare encounter seeds a card anchored at
        // that instant, so `retrievability` reads ~0.999 minutes later and
        // clears any threshold in (0,1) — for ANY seed stability; at t≈0 the
        // forgetting curve is ~1 regardless. But that card records that the
        // FORM was heard. Nothing ever presented the meaning, so there is no
        // memory whose recall the number could describe.
        //
        // Hence the gate: the reviewer road suppresses only for a card whose
        // meaning has actually been PRESENTED — a glossed/hover encounter
        // carrying its label, or a graded review (`meaning_presented`, the
        // UNKNOWN_SENSE discriminator). A bare-only card never suppresses,
        // however recently it was heard.
        //
        // Deliberately NOT a maturity requirement (tried; the founder rejected
        // it as over-glossing): a word learned last week has stability well
        // under 21 days and is still learned. Once a meaning HAS been seen,
        // the threshold does its real job — how far may recall decay before
        // the label returns. And a learner who infers a meaning from bare
        // exposure alone can say so: that is the word-box graduation tap
        // (`marked_known`), which is the branch above this one.
        let meaning_seen = projections
            .deck
            .cards
            .get(&(lemma.clone(), savi_core::review::Direction::Comprehension))
            .is_some_and(savi_core::review::LemmaCards::meaning_presented);
        let learning = aggs.get(&lemma).is_some_and(|a| {
            a.knowledge_bucket == Some(savi_core::vocab::Bucket::WordBox)
        });
        if marked_known || (!learning && meaning_seen && p >= threshold) {
            out.push(GlossWord {
                word: word.clone(),
                lemma: Some(lemma),
                skip: Some(GlossSkip::Known),
                proficiency: Some(p),
                gloss: None,
            });
            continue;
        }
        out.push(GlossWord {
            word: word.clone(),
            lemma: Some(lemma),
            skip: None,
            proficiency: Some(p),
            gloss: None, // filled below, once we know which words survived
        });
    }

    translate_survivors(&state, &user, &body, &lang, &mut out).await;

    Ok(Json(GlossResponse {
        words: out,
        threshold,
        generated_at: now,
    }))
}

/// Fill in labels for the words that weren't skipped. Runs off the request
/// thread because the provider calls are blocking. A missing AI config (or a
/// total provider failure) leaves the labels empty — never an error, since the
/// DECISIONS are still valid and the client renders plain text for a word with
/// no label.
async fn translate_survivors(
    state: &Arc<AppState>,
    user: &str,
    body: &GlossBody,
    lang: &str,
    out: &mut [GlossWord],
) {
    let Some(ai) = state.ai.clone() else { return };
    // The learner's own provider keys, ahead of savi's (SV-10). Resolved once
    // per line, not once per word — it is cached, but six concurrent tasks
    // racing the same cache miss would be six pointless SELECTs.
    let user_ai = Arc::new(crate::ai::user_ai(state, user).await);
    let pending: Vec<(usize, String)> = out
        .iter()
        .enumerate()
        .filter(|(_, w)| w.skip.is_none())
        .map(|(i, w)| (i, w.word.clone()))
        .collect();
    if pending.is_empty() {
        return;
    }
    let (line, gloss_lang, source) =
        (body.line.clone(), body.gloss_lang.clone(), lang.to_string());

    // CONCURRENT, and the reason is the learner who has just started a
    // language. The provider call is blocking (`ureq`, with retries), and this
    // used to run the words of a line one after another. That was tolerable
    // only because a practised learner skips most words: with a full Spanish
    // history, two or three survive the known-check and the serial cost is
    // invisible.
    //
    // A NEW language inverts it. Nothing is known, so nothing is skipped and
    // every content word on every line is pending — ten-plus serial round
    // trips per subtitle. That reliably passed the extension's 8s per-line
    // budget, which aborts the fetch, so French glossing showed up as an
    // endless run of cancelled requests (founder report, SV-33 dogfooding).
    // The words are independent, so the only thing serialising them was this
    // loop.
    //
    // Bounded rather than a free-for-all: a long line would otherwise open a
    // dozen simultaneous provider connections, and several lines are in flight
    // at once (the extension prefetches upcoming cues). Six keeps a typical
    // line to a couple of rounds while leaving the provider's rate limit
    // room — the budget this has to fit in is the 8s above, not zero.
    const MAX_CONCURRENT_TRANSLATIONS: usize = 6;

    let mut queue = pending.into_iter();
    let mut set = tokio::task::JoinSet::new();

    let spawn_one =
        |set: &mut tokio::task::JoinSet<(usize, Option<String>)>,
         item: (usize, String)| {
            let (i, word) = item;
            let (ai, user_ai, line, gloss_lang, source) = (
                ai.clone(),
                user_ai.clone(),
                line.clone(),
                gloss_lang.clone(),
                source.clone(),
            );
            // spawn_blocking, not spawn: `translate_in_context` blocks on
            // network I/O and would otherwise stall an async worker thread.
            set.spawn_blocking(move || {
                (
                    i,
                    crate::ai::translate_in_context(
                        &ai,
                        &user_ai,
                        &word,
                        &gloss_lang,
                        &source,
                        &line,
                    ),
                )
            });
        };

    for _ in 0..MAX_CONCURRENT_TRANSLATIONS {
        match queue.next() {
            Some(item) => spawn_one(&mut set, item),
            None => break,
        }
    }

    while let Some(joined) = set.join_next().await {
        // A panicked translation loses that word's label and nothing else —
        // the DECISIONS are already correct, and a word with no label renders
        // as plain text.
        if let Ok((i, gloss)) = joined {
            out[i].gloss = gloss;
        }
        if let Some(item) = queue.next() {
            spawn_one(&mut set, item);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use savi_core::analyzer::AnalyzedToken;

    fn tok(surface: &str, pos: &str) -> AnalyzedToken {
        AnalyzedToken {
            surface: surface.into(),
            lemma: surface.into(),
            pos: pos.into(),
            pos_sub: "*".into(),
            reading: None,
        }
    }

    #[test]
    fn segmenting_keeps_words_in_order_once_each() {
        // What lindera hands back for `すみません、パスポートを見せて
        // ください。パスポート` — punctuation is a token too, and a
        // repeated word would otherwise be decided twice.
        let tokens = [
            tok("すみません", "感動詞"),
            tok("、", "記号"),
            tok("パスポート", "名詞"),
            tok("を", "助詞"),
            tok("見せ", "動詞"),
            tok("て", "助詞"),
            tok("ください", "動詞"),
            tok("。", "記号"),
            tok(" ", "記号"),
            tok("パスポート", "名詞"),
        ];
        assert_eq!(
            segment(&tokens),
            ["すみません", "パスポート", "を", "見せ", "て", "ください"]
        );
    }

    #[test]
    fn a_body_without_words_deserializes() {
        let body: GlossBody = serde_json::from_str(
            r#"{"lang":"ja","glossLang":"en","line":"はい"}"#,
        )
        .unwrap();
        assert!(body.words.is_none());
    }
}
