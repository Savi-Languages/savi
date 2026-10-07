use savi_cloud::watch_selection::{validate_decision, Evidence, Pick};
fn ev(known: bool) -> Vec<Evidence> {
    vec![Evidence {
        lemma: "準備".into(),
        surface: "準備".into(),
        status: if known { "known" } else { "no_evidence" }.into(),
        recall: None,
        reviews: 0,
        prior_exposure_days: 0,
    }]
}
fn pick(category: &str) -> Pick {
    Pick {
        decision: "save".into(),
        category: category.into(),
        focus: "準備".into(),
        quote: "準備".into(),
        meaning: "preparation".into(),
        reason: "Useful when explaining delays".into(),
        novelty: "".into(),
        confidence: 0.95,
        target_lemmas: vec!["準備".into()],
    }
}
#[test]
fn familiar_words_cannot_be_invented_as_unknown() {
    assert!(validate_decision(pick("new_word"), "準備した", &ev(true)).is_err());
}
#[test]
fn useful_new_sense_can_qualify_with_known_words() {
    let mut p = pick("unique_sentence");
    p.novelty =
        "A nonliteral use in this scene that is not covered by the supplied \
             learned senses"
            .into();
    assert!(validate_decision(p, "準備した", &ev(true)).is_ok());
}
#[test]
fn low_confidence_and_hallucinated_quotes_are_deferred() {
    let mut p = pick("new_word");
    p.confidence = 0.6;
    assert!(validate_decision(p, "準備した", &ev(false)).is_err());
    let mut p = pick("new_word");
    p.quote = "別の文章".into();
    assert!(validate_decision(p, "準備した", &ev(false)).is_err());
}

#[test]
fn useful_grounded_candidate_is_not_vetoed_by_an_uncalibrated_confidence_score()
{
    let mut p = pick("new_word");
    p.confidence = 0.75;
    assert!(validate_decision(p, "準備した", &ev(false)).is_ok());
}
#[test]
fn missing_evidence_is_not_proof_of_known() {
    let mut p = pick("already_known");
    p.decision = "skip".into();
    assert!(validate_decision(p, "準備した", &ev(false)).is_err());
}
#[test]
fn ordinary_familiar_line_is_skipped() {
    let mut p = pick("already_known");
    p.decision = "skip".into();
    assert!(validate_decision(p, "準備した", &ev(true)).is_ok());
}

#[test]
fn strong_lane_never_uses_a_generic_free_or_fast_provider() {
    use savi_cloud::ai::{
        select_watch_line, AiState, ChatMessage, ChatProvider, FakeLlm,
    };
    let fake = std::sync::Arc::new(
        FakeLlm::default().with_chat("groq", Ok("weak fallback")),
    );
    let ai = AiState::from_parts(
        vec![ChatProvider::new("groq", false, "fast")],
        vec![],
        fake.clone(),
    );
    assert!(select_watch_line(
        &ai,
        &savi_cloud::ai::UserAi::default(),
        &[ChatMessage {
            role: "user".into(),
            content: "test".into(),
            cache: false,
        }]
    )
    .is_none());
    assert!(fake.chat_calls().is_empty());
}
