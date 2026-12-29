use super::*;

#[test]
fn implicit_weight_interpolates_between_noop_and_full_good() {
    let base = PairState {
        stability: 5.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let at = 10 * DAY_MS;

    let mut zero = base;
    zero.apply_implicit(0.0, true, 0.0, at, false);
    assert!((zero.stability - 5.0).abs() < 1e-9);

    // w = 1.0 equals a full Good stability gain AT THE CURRENT
    // DIFFICULTY (implicit events never move D; a graded review updates
    // D first, so it differs slightly by construction).
    let mut full = base;
    full.apply_implicit(1.0, true, 0.0, at, false);
    let r = retrievability(&base, at);
    let expected = base.stability
        * stability_increase(base.stability, base.difficulty, r, 3);
    assert!((full.stability - expected).abs() < 1e-9);
    assert_eq!(full.difficulty, base.difficulty);

    let mut frac = base;
    frac.apply_implicit(0.10, true, 0.0, at, false);
    assert!(frac.stability > 5.0 && frac.stability < full.stability);
}

#[test]
fn an_unaided_read_of_a_known_word_beats_being_told() {
    // The founder's argument, made concrete: a bare word demands the
    // retrieval that a glossed one hands you, so where the retrieval
    // probably SUCCEEDED it must be worth more. Under the old flat 0.05 it
    // was worth half as much, which had retrieval-vs-restudy backwards.
    let base = PairState {
        stability: 5.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let at = DAY_MS / 2; // r ≈ 0.99 — you almost certainly knew it
    assert!(retrievability(&base, at) > 0.95);

    let mut bare = base;
    bare.apply_implicit(w().bare_read, false, 0.0, at, true);
    let mut glossed = base;
    glossed.apply_implicit(w().glossed, true, 0.0, at, false);

    assert!(
        bare.stability - 5.0 > (glossed.stability - 5.0) * 1.5,
        "bare {} should clearly beat glossed {} at high r",
        bare.stability,
        glossed.stability,
    );
}

#[test]
fn being_told_beats_a_read_you_probably_failed() {
    // The other side of the same rule, and why this is a SCALE rather than
    // a swap: if the word was likely gone, seeing the meaning is real
    // restudy while an unobserved retrieval probably never happened.
    let base = PairState {
        stability: 5.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let at = 200 * DAY_MS; // r ≈ 0.31
    assert!(retrievability(&base, at) < 0.4);

    let mut bare = base;
    bare.apply_implicit(w().bare_read, false, 0.0, at, true);
    let mut glossed = base;
    glossed.apply_implicit(w().glossed, true, 0.0, at, false);

    assert!(
        bare.stability < glossed.stability,
        "at low r, glossed {} should beat bare {}",
        glossed.stability,
        bare.stability,
    );
}

#[test]
fn bare_credit_is_proportional_to_retrievability() {
    // The mechanism itself, isolated from the forgetting curve: same state,
    // same instant, the scaled call earns exactly `r` times the unscaled.
    let base = PairState {
        stability: 5.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let at = 10 * DAY_MS;
    let r = retrievability(&base, at);

    let mut scaled = base;
    scaled.apply_implicit(w().bare_read, false, 0.0, at, true);
    let mut flat = base;
    flat.apply_implicit(w().bare_read, false, 0.0, at, false);

    let ratio = (scaled.stability - 5.0) / (flat.stability - 5.0);
    assert!((ratio - r).abs() < 1e-9, "expected ×{r}, got ×{ratio}");
}

#[test]
fn bare_credit_peaks_in_the_middle_and_fades_at_both_ends() {
    // Deliberately humped, and worth pinning because it is the property
    // that makes a flat weight wrong in BOTH directions: a word you
    // certainly knew has little left to strengthen, and one you certainly
    // did not was probably never retrieved.
    let gain = |elapsed_days: f64| {
        let base = PairState {
            stability: 5.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let mut s = base;
        s.apply_implicit(
            w().bare_read,
            false,
            0.0,
            (elapsed_days * DAY_MS as f64) as i64,
            true,
        );
        s.stability - 5.0
    };
    let certain = gain(0.05); // r ≈ 1.00
    let middle = gain(90.0); // r ≈ 0.44
    let gone = gain(5000.0); // r ≈ 0.07

    assert!(
        middle > certain,
        "middle {middle} should beat near-certain {certain}"
    );
    assert!(
        middle > gone,
        "middle {middle} should beat long-gone {gone}"
    );
}

#[test]
fn bare_anchor_reset_is_partial_by_retrievability() {
    let base = PairState {
        stability: 5.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let at = 20 * DAY_MS;
    let r = retrievability(&base, at);

    let mut bare = base;
    bare.apply_implicit(w().bare_read, false, 0.0, at, false);
    let expected_anchor = (at as f64 * r) as i64;
    assert!(
        (bare.anchor_ms - expected_anchor).abs() < 2,
        "partial reset ∝ R"
    );

    let mut glossed = base;
    glossed.apply_implicit(w().glossed, true, 0.0, at, false);
    assert_eq!(glossed.anchor_ms, at, "aided contexts reset fully");
}

#[test]
fn hover_bumps_difficulty_others_do_not() {
    let base = PairState {
        stability: 5.0,
        difficulty: 5.0,
        anchor_ms: 0,
        reviews: 1,
    };
    let mut hover = base;
    hover.apply_implicit(
        w().hover_glossed,
        true,
        w().hover_difficulty_step,
        DAY_MS,
        false,
    );
    assert!(
        (hover.difficulty - (5.0 + 0.25 * 2.0 * FSRS_WEIGHTS[6])).abs() < 1e-9
    );

    let mut glossed = base;
    glossed.apply_implicit(w().glossed, true, 0.0, DAY_MS, false);
    assert_eq!(glossed.difficulty, 5.0);
}

// ---- hover-gloss as a partial "Again" --------------------------------
//
// Revealing a gloss on demand is the clearest evidence the log ever
// carries that a word was NOT known. Until 2026-08-18 the scheduler read
// it as reinforcement and pushed the card's next review FURTHER out. These
// pin the corrected reading — and, just as importantly, pin that the
// correction reaches only rows that carry a qualifying measured dwell.
