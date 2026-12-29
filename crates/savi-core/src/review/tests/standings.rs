use super::*;

#[test]
fn word_standings_cover_every_candidate_and_agree_with_the_session() {
    let mut encounters = Vec::new();
    for i in 0..10 {
        encounters.push(enc(
            &format!("palabra{i}"),
            EncounterContext::Glossed,
            Some(&format!("word{i}")),
            (i as i64 + 1) * DAY_MS,
        ));
    }
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let now = EPOCH + 40 * DAY_MS;

    let standings =
        standings(&deck, Direction::Comprehension, now, 20.0, |_| false);
    // Unbounded, unlike a session: every candidate is present.
    assert_eq!(standings.len(), 10);

    // The list and the reviewer must not disagree — this is the whole
    // reason `word_standings` reuses `assemble_session` rather than
    // recomputing the model. Both scores must match, not just the ranking
    // key: the list shows `urgency` for compatibility and orders by
    // `comprehension_gain`, so a divergence in either is a visible bug.
    let session = session(
        &deck,
        Direction::Comprehension,
        5,
        now,
        20.0,
        42,
        0.0,
        |_| false,
    );
    for card in &session {
        let s = standings
            .get(&card.lemma)
            .expect("session card must be in the standings");
        assert!(
            (s.urgency - card.urgency).abs() < 1e-12,
            "urgency must match exactly"
        );
        assert!(
            (s.comprehension_gain - card.comprehension_gain).abs() < 1e-12,
            "comprehension gain must match exactly"
        );
    }

    // The top of the standings by the RANKING KEY is the top the session
    // drew from. That key is comprehension gain (SV-45), not urgency.
    let mut ranked: Vec<_> = standings.iter().collect();
    ranked.sort_by(|a, b| {
        b.1.comprehension_gain
            .partial_cmp(&a.1.comprehension_gain)
            .unwrap()
            .then_with(|| a.0.cmp(b.0))
    });
    // Every picked card must clear the vicinity band around the cut, which
    // is exactly what `assemble_session` promises: the top-N, with
    // near-ties (within 5% of the boundary) rotated so they take turns
    // rather than starve.
    //
    // Stated as a bound rather than as set overlap on purpose. Overlap
    // assumed the scores are well spread, which was true of unbounded
    // urgency and is not true here: these ten cards differ only in when
    // they were met, so after forty days they sit at nearly the same
    // retrievability and the band legitimately spans all of them. An
    // overlap assertion would be measuring the test deck, not the code.
    let boundary = ranked[4].1.comprehension_gain;
    let floor = boundary - boundary.abs() * 0.05;
    for card in &session {
        assert!(
            card.comprehension_gain >= floor,
            "{} was selected at gain {} but the cut is {boundary} (band \
                 floor {floor})",
            card.lemma,
            card.comprehension_gain
        );
    }

    // Every standing carries a real due instant.
    for (lemma, s) in &standings {
        assert!(s.due_at_ms > 0, "{lemma} has no due instant");
        assert!(s.retrievability > 0.0 && s.retrievability <= 1.0);
    }
}

#[test]
fn word_standings_report_one_card_not_three() {
    // The trio must describe the SAME sense — the governing (lowest
    // stability) one, which is also what `known_lemmas` judges. Mixing
    // "weakest stability, weakest retrievability, hardest difficulty"
    // would print a row describing no card that exists.
    let now = 100 * DAY_MS;
    let mut deck = Deck::default();
    let cards = deck
        .cards
        .entry((String::from("llevar"), Direction::Comprehension))
        .or_default();
    // The weak sense is ALSO the easier one, so a row that mixed sources
    // would report difficulty 9 next to stability 2.
    cards.senses.insert(
        "carry".into(),
        PairState {
            stability: 300.0,
            difficulty: 9.0,
            anchor_ms: now - DAY_MS,
            reviews: 4,
        },
    );
    cards.senses.insert(
        "wear".into(),
        PairState {
            stability: 2.0,
            difficulty: 3.0,
            anchor_ms: now - DAY_MS,
            reviews: 1,
        },
    );
    cards.labels.insert("carry".into(), "to carry".into());
    cards.labels.insert("wear".into(), "to wear".into());
    cards.exposure.insert("carry".into(), 5);
    cards.exposure.insert("wear".into(), 5);

    let wear = cards.senses["wear"];
    let earliest = cards.senses.values().map(due_at_ms).min().unwrap();

    let standings =
        standings(&deck, Direction::Comprehension, now, 20.0, |_| false);
    let s = &standings["llevar"];
    assert_eq!(s.stability, 2.0, "governing sense is the least stable one");
    assert_eq!(
        s.difficulty, 3.0,
        "…and its difficulty comes from the same card"
    );
    assert!(
        (s.retrievability - retrievability(&wear, now)).abs() < 1e-12,
        "…as does its retrievability"
    );

    // Due is deliberately the EARLIEST across senses, not the governing
    // sense's — it answers "when does this word next need attention".
    assert_eq!(s.due_at_ms, earliest);
}

#[test]
fn word_standings_respect_the_exclusion_hook() {
    let encounters = vec![
        enc("nube", EncounterContext::Glossed, Some("cloud"), DAY_MS),
        enc("lluvia", EncounterContext::Glossed, Some("rain"), DAY_MS),
    ];
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let standings =
        standings(&deck, Direction::Comprehension, 10 * DAY_MS, 20.0, |l| {
            l == "nube"
        });
    assert!(!standings.contains_key("nube"));
    assert!(standings.contains_key("lluvia"));
}

#[test]
fn histogram_bins_are_fixed_so_progress_is_visible() {
    // The founder's requirement: reviewing should visibly slide the curve
    // LEFT. That is impossible on a self-normalizing axis — the old bins
    // spanned the observed min..max of urgency, so the shape always
    // refilled the width no matter what the user did.
    let mut deck = Deck::default();
    let now = 100 * DAY_MS;
    let mut put = |lemma: &str, stability: f64, anchor_ms: i64| {
        let cards = deck
            .cards
            .entry((lemma.to_string(), Direction::Comprehension))
            .or_default();
        cards.senses.insert(
            "g".into(),
            PairState {
                stability,
                difficulty: 5.0,
                anchor_ms,
                reviews: 1,
            },
        );
        cards.labels.insert("g".into(), "gloss".into());
    };
    // Three badly-decayed words: long past due, so deficit is near 1.
    put("a", 1.0, now - 60 * DAY_MS);
    put("b", 1.0, now - 60 * DAY_MS);
    put("c", 1.0, now - 60 * DAY_MS);

    let (backlog, bins) =
        histogram(&deck, Direction::Comprehension, now, 20.0, 10, |_| false);
    assert_eq!(backlog, 3);
    assert_eq!(bins.len(), 10, "every bin is emitted, including empty ones");
    // Fixed edges, independent of the data.
    assert!((bins[0].bin_min - 0.0).abs() < 1e-9);
    assert!((bins[9].bin_max - 1.0).abs() < 1e-9);
    // All the mass sits on the RIGHT half — these words are mostly gone.
    let right: u64 = bins[5..].iter().map(|b| b.count).sum();
    assert_eq!(right, 3, "forgotten words belong on the right: {bins:?}");
    assert_eq!(bins[0].count, 0);

    // Now review them: retrievability jumps to ~1, deficit to ~0.
    for lemma in ["a", "b", "c"] {
        let cards = deck
            .cards
            .get_mut(&(lemma.to_string(), Direction::Comprehension))
            .unwrap();
        let state = cards.senses.get_mut("g").unwrap();
        state.anchor_ms = now;
        state.stability = 30.0;
    }
    let (_, after) =
        histogram(&deck, Direction::Comprehension, now, 20.0, 10, |_| false);
    assert_eq!(after.len(), 10);
    assert_eq!(
        after[0].count, 3,
        "reviewing moved the mass to the left: {after:?}"
    );
    assert_eq!(after[5..].iter().map(|b| b.count).sum::<u64>(), 0);
    // …and the axis did NOT rescale to follow it, which is the whole point.
    assert!((after[0].bin_min - 0.0).abs() < 1e-9);
    assert!((after[9].bin_max - 1.0).abs() < 1e-9);
}

#[test]
fn histogram_emits_empty_bins_rather_than_stopping_short() {
    // "Don't just make the curve disappear; lower it to 0 instead."
    // One word, well remembered: bin 0 has it, bins 1..9 are present with
    // count 0 so the curve descends to the axis rather than ending.
    let mut deck = Deck::default();
    let now = 100 * DAY_MS;
    let cards = deck
        .cards
        .entry(("fresco".to_string(), Direction::Comprehension))
        .or_default();
    cards.senses.insert(
        "g".into(),
        PairState {
            stability: 100.0,
            difficulty: 5.0,
            anchor_ms: now,
            reviews: 2,
        },
    );
    cards.labels.insert("g".into(), "fresh".into());

    let (_, bins) =
        histogram(&deck, Direction::Comprehension, now, 20.0, 10, |_| false);
    assert_eq!(bins.len(), 10);
    assert_eq!(bins[0].count, 1);
    assert!(bins[1..].iter().all(|b| b.count == 0));
}

#[test]
fn an_empty_deck_still_yields_a_full_axis() {
    let deck = Deck::default();
    let (backlog, bins) =
        histogram(&deck, Direction::Comprehension, 0, 20.0, 10, |_| false);
    assert_eq!(backlog, 0);
    assert_eq!(bins.len(), 10, "the axis exists even with nothing on it");
    assert!(bins.iter().all(|b| b.count == 0));
}

#[test]
fn histogram_bins_cover_all_candidates() {
    let mut encounters = Vec::new();
    for i in 0..8 {
        encounters.push(enc(
            &format!("w{i}"),
            EncounterContext::Glossed,
            Some(&format!("g{i}")),
            (i as i64 + 1) * DAY_MS,
        ));
    }
    let deck = Deck::fold("es", &encounters, &[], w(), identity);
    let (backlog, bins) = histogram(
        &deck,
        Direction::Comprehension,
        EPOCH + 40 * DAY_MS,
        20.0,
        4,
        |_| false,
    );
    assert_eq!(bins.len(), 4);
    assert_eq!(bins.iter().map(|b| b.count).sum::<u64>(), 8);
    assert!(backlog > 0);
}

// ---- simulation helpers (SV-30) ---------------------------------------
