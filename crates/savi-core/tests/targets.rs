use savi_core::{
    analyzer::AnalyzerRegistry, review::Deck, subtitle::parse_subtitles,
    targets::*,
};
use std::collections::HashSet;

#[test]
fn profiles_use_lemmas_scrub_noise_and_preserve_first_and_shortest_cues() {
    let analyzer = AnalyzerRegistry::new().get("es").unwrap();
    let cues = parse_subtitles(
        "1\n00:00:01,000 --> 00:00:03,000\n[sonido] La \
         casa es una casa grande.\n\n2\n00:00:04,000 --> 00:00:06,000\
          \nCasas.\n",
    )
    .unwrap();
    let profile = build_profile(analyzer.as_ref(), &cues);
    let house = profile.lemmas.iter().find(|l| l.lemma == "casa").unwrap();
    assert_eq!(house.count, 3);
    assert_eq!(house.first_at_ms, 1000);
    assert_eq!(house.example_cue, "Casas.");
    assert!(!profile.lemmas.iter().any(|l| l.lemma == "sonido"));
}

fn word(lemma: &str, count: u32) -> ProfileLemma {
    ProfileLemma {
        lemma: lemma.into(),
        count,
        first_at_ms: 0,
        first_cue_index: 0,
        example_cue: lemma.into(),
        reading: None,
        pos: "content".into(),
        mid_cue_count: 0,
        mid_cue_upper: 0,
    }
}
fn profile(words: Vec<ProfileLemma>) -> EpisodeProfile {
    EpisodeProfile {
        lang: "es".into(),
        analyzer_version: PROFILE_VERSION.into(),
        lemmas: words,
    }
}

#[test]
fn rules_exclude_known_and_suppressed_and_never_pad_a_short_list() {
    let p = profile(vec![
        word("known", 100),
        word("suppressed", 100),
        word("rare", 4),
        word("common", 4),
    ]);
    let known = HashSet::from(["known".into()]);
    let suppressed = HashSet::from(["suppressed".into()]);
    let ranked = score_profiles(
        &[(0, &p)],
        &Deck::default(),
        &known,
        &suppressed,
        1000,
        &|s| if s == "common" { Some(1) } else { None },
        true,
    );
    assert_eq!(
        ranked.iter().map(|t| t.lemma.as_str()).collect::<Vec<_>>(),
        ["common", "rare"]
    );
    assert_eq!(ranked[0].score, 4.0);
    assert_eq!(ranked[1].score, 1.6);
}

#[test]
fn season_includes_words_only_in_future_episodes_and_discounts_each_occurrence()
{
    let first = profile(vec![word("shared", 2)]);
    let future = profile(vec![word("shared", 2), word("future", 3)]);
    let ranked = score_profiles(
        &[(0, &first), (1, &future)],
        &Deck::default(),
        &HashSet::new(),
        &HashSet::new(),
        1000,
        &|_| None,
        false,
    );
    assert_eq!(ranked[0].lemma, "shared");
    assert!((ranked[0].score - 3.4).abs() < 1e-9);
    assert!((ranked[1].score - 2.1).abs() < 1e-9);
    assert_eq!(ranked[1].episodes_away, 1);
    // Missing frequency data is neutral, not off-list.
    assert_eq!(ranked[1].band, None);
}

#[test]
fn rejects_mid_cue_names_but_not_german_capitalized_nouns() {
    let mut name = word("Felix", 4);
    name.mid_cue_count = 4;
    name.mid_cue_upper = 4;
    let mut p = profile(vec![name]);
    let score = |p: &EpisodeProfile| {
        score_profiles(
            &[(0, p)],
            &Deck::default(),
            &HashSet::new(),
            &HashSet::new(),
            1000,
            &|_| None,
            false,
        )
    };
    assert!(score(&p).is_empty());
    p.lang = "de".into();
    assert_eq!(score(&p).len(), 1);
}

#[test]
fn half_known_words_receive_only_the_remaining_comprehension_benefit() {
    let mut deck = Deck::default();
    savi_core::review::apply_watch_exposure(
        &mut deck,
        "partial",
        1_000,
        &Default::default(),
    );
    let p = profile(vec![word("partial", 10), word("stranger", 10)]);
    let ranked = score_profiles(
        &[(0, &p)],
        &deck,
        &HashSet::new(),
        &HashSet::new(),
        86_401_000,
        &|_| None,
        false,
    );
    assert_eq!(ranked[0].lemma, "stranger");
    assert!(ranked[1].recall > 0.0 && ranked[1].recall < 1.0);
    assert!((ranked[1].score - 10.0 * (1.0 - ranked[1].recall)).abs() < 1e-9);
}

#[test]
fn a_long_cue_excerpt_always_contains_its_target() {
    let analyzer = AnalyzerRegistry::new().get("es").unwrap();
    let text = format!("{} hospital", "la casa ".repeat(100));
    let p = build_profile(
        analyzer.as_ref(),
        &[savi_core::subtitle::SubtitleLine {
            index: 0,
            start_ms: 0,
            end_ms: 1000,
            text,
        }],
    );
    let hospital = p.lemmas.iter().find(|l| l.lemma == "hospital").unwrap();
    assert!(hospital.example_cue.contains("hospital"));
    assert!(hospital.example_cue.chars().count() <= 500);
}
