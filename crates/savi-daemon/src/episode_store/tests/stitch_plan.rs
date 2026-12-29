use super::*;

#[test]
fn non_overlapping_takes_are_both_included_whole() {
    // Take A covers 0..20min; take B covers 40..60min — disjoint.
    let steps = plan_take_stitch(&[
        layer("A", &[(0, 1_200_000)]),
        layer("B", &[(2_400_000, 3_600_000)]),
    ]);
    assert_eq!(
        clips(&steps),
        vec![
            (0, 1_200_000, "A".into()),
            (2_400_000, 3_600_000, "B".into())
        ]
    );
}

#[test]
fn first_take_wins_the_overlap_by_default() {
    // A = 0..20min, B = 15..35min. Priority order [A, B] → A keeps the
    // 15..20 overlap; B contributes only the new 20..35.
    let steps = plan_take_stitch(&[
        layer("A", &[(0, 1_200_000)]),
        layer("B", &[(900_000, 2_100_000)]),
    ]);
    assert_eq!(
        clips(&steps),
        vec![
            (0, 1_200_000, "A".into()),
            (1_200_000, 2_100_000, "B".into())
        ]
    );
}

#[test]
fn reordering_makes_the_later_take_win_the_overlap() {
    // Same two takes, priority [B, A] → B keeps 15..35; A contributes
    // only the earlier 0..15.
    let steps = plan_take_stitch(&[
        layer("B", &[(900_000, 2_100_000)]),
        layer("A", &[(0, 1_200_000)]),
    ]);
    assert_eq!(
        clips(&steps),
        vec![(0, 900_000, "A".into()), (900_000, 2_100_000, "B".into())]
    );
}

#[test]
fn a_take_fully_covered_by_a_higher_priority_take_contributes_nothing() {
    let steps = plan_take_stitch(&[
        layer("A", &[(0, 1_200_000)]),
        layer("B", &[(300_000, 900_000)]),
    ]);
    assert_eq!(clips(&steps), vec![(0, 1_200_000, "A".into())]);
    assert!(
        steps.iter().all(|s| !s.input.ends_with("B.m4a")),
        "B is fully shadowed"
    );
}

#[test]
fn fully_overlapping_rewatch_adds_no_new_audio() {
    // Re-watching exactly what's already covered → second take is a no-op.
    let steps = plan_take_stitch(&[
        layer("A", &[(0, 600_000)]),
        layer("B", &[(0, 600_000)]),
    ]);
    assert_eq!(clips(&steps), vec![(0, 600_000, "A".into())]);
}

// ── Store persistence (no ffmpeg) ────────────────────────────────────
