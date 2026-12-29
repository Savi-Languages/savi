use super::fixtures::analysis;
use super::*;

#[test]
fn dictionary_forms_share_identity_but_compounds_and_senses_do_not() {
    let a = savi_core::analyzer::AnalyzerRegistry::new();
    let first = candidates(&a, "食べる");
    let second = candidates(&a, "食べました");
    assert!(!first.is_empty());
    assert!(first
        .iter()
        .any(|x| second.iter().any(|y| x.point.id == y.point.id)));
    let food = candidates(&a, "食べ物");
    assert!(!first
        .iter()
        .any(|x| food.iter().any(|y| x.point.id == y.point.id)));
    assert!(second
        .iter()
        .all(|c| c.point.term != "ます" && c.point.term != "た"));
}

#[test]
fn ai_cannot_invent_a_point_or_claim_a_missing_seed() {
    let a = savi_core::analyzer::AnalyzerRegistry::new();
    let cs = candidates(&a, "食べました");
    let target = Target {
        familiarity: savi_cloud::review_pipeline::Familiarity::LikelyUnfamiliar,
        point: cs[0].point.clone(),
        quote: cs[0].quote.clone(),
        reason: "Useful verb in this sentence".into(),
        covered_by: Some("invented".into()),
    };
    assert!(validate(
        Analysis {
            targets: vec![target],
            ..Default::default()
        },
        &cs,
        &[]
    )
    .is_err());
}

#[test]
fn polite_endings_cannot_be_reinterpreted_as_homophonic_content_words() {
    let a = savi_core::analyzer::AnalyzerRegistry::new();
    let cs = candidates(&a, "つながりました。");
    assert!(
        cs.iter().all(|c| c.point.term != "真下"),
        "ました is a polite ending, not the noun 真下"
    );
}

#[test]
fn unclassified_old_analysis_defaults_to_uncertain() {
    let mut a = serde_json::to_value(analysis("食べました")).unwrap();
    a["targets"][0]
        .as_object_mut()
        .unwrap()
        .remove("familiarity");
    let a: Analysis = serde_json::from_value(a).unwrap();
    assert_eq!(
        serde_json::to_value(a).unwrap()["targets"][0]["familiarity"],
        "uncertain"
    );
}

#[test]
fn model_selects_short_ids_and_cannot_rewrite_dictionary_identity_or_quote() {
    let cs = candidates(
        &savi_core::analyzer::AnalyzerRegistry::default(),
        "食べました",
    );
    let raw = serde_json::json!({"defer":false,
        "targets":[{"candidateId":0,
        "point":{"id":"invented"},
        "quote":"invented",
        "reason":"Exact supplied meaning",
        "coveredBy":null,
    "familiarity":"uncertain"}]});
    let selected = parse_selection(&raw.to_string(), &cs).unwrap();
    assert_eq!(selected.targets[0].point.id, cs[0].point.id);
    assert_eq!(selected.targets[0].quote, cs[0].quote);
    assert!(
        parse_selection(r#"{"targets":[{"candidateId":999999}]}"#, &cs)
            .is_err()
    );
    assert!(
        parse_selection(r#"{"targets":[{"candidateId":-1}]}"#, &cs).is_err()
    );
}

#[test]
fn explicit_sense_confirmation_cannot_be_reinterpreted_as_another_sense() {
    let cs =
        candidates(&savi_core::analyzer::AnalyzerRegistry::new(), "食べる");
    let c = &cs[0];
    let seed = Knowledge {
        id: "known:other-sense".into(),
        forms: c.point.forms.clone(),
        meaning: "different contextual sense".into(),
        source: "confirmed".into(),
        points: vec!["other-sense".into()],
    };
    let a = Analysis {
        targets: vec![Target {
            point: c.point.clone(),
            quote: c.quote.clone(),
            reason: "Same spelling".into(),
            covered_by: Some(seed.id.clone()),
            familiarity: Familiarity::LikelyFamiliar,
        }],
        ..Default::default()
    };
    assert_eq!(
        validate(a.clone(), &cs, &[seed.clone()]).err().as_deref(),
        Some("unsupported_coverage")
    );
    let matching = Knowledge {
        points: vec![c.point.id.clone()],
        ..seed
    };
    assert!(
        validate(a, &cs, &[matching]).is_ok(),
        "the explicitly confirmed sense remains supported"
    );
}
