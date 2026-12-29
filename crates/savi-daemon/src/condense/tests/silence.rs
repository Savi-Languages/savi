use super::*;

#[test]
fn parse_silencedetect_reads_ffmpegs_pairs() {
    let out = "\
[silencedetect @ 0x1] silence_start: 4.5
[silencedetect @ 0x1] silence_end: 9.25 | silence_duration: 4.75
[silencedetect @ 0x1] silence_start: 20
[silencedetect @ 0x1] silence_end: 22.5 | silence_duration: 2.5
";
    assert_eq!(
        parse_silencedetect(out),
        vec![(4500, 9250), (20_000, 22_500)]
    );
    assert!(parse_silencedetect("nothing here").is_empty());

    // A file that ENDS in silence emits a start with no end. Dropping it
    // would leave the silent tail claimed as covered, which is exactly the
    // partial-capture case this exists for.
    let open = "[silencedetect @ 0x1] silence_start: 30.5\n";
    assert_eq!(parse_silencedetect(open), vec![(30_500, i64::MAX)]);
}

#[test]
fn subtract_ranges_cuts_holes_out_of_coverage() {
    // Hole in the middle splits the range.
    assert_eq!(
        subtract_ranges(&[(0, 100)], &[(40, 60)]),
        vec![(0, 40), (60, 100)]
    );
    // Holes at the edges trim it.
    assert_eq!(subtract_ranges(&[(0, 100)], &[(0, 30)]), vec![(30, 100)]);
    assert_eq!(
        subtract_ranges(&[(0, 100)], &[(80, i64::MAX)]),
        vec![(0, 80)]
    );
    // A hole swallowing the range leaves nothing — the whole take was dead
    // air, and no line should be kept.
    assert!(subtract_ranges(&[(10, 90)], &[(0, 200)]).is_empty());
    // Non-overlapping holes and empty inputs are no-ops.
    assert_eq!(subtract_ranges(&[(0, 50)], &[(60, 70)]), vec![(0, 50)]);
    assert_eq!(subtract_ranges(&[(0, 50)], &[]), vec![(0, 50)]);
    assert!(subtract_ranges(&[], &[(0, 10)]).is_empty());
    // Multiple holes in one range.
    assert_eq!(
        subtract_ranges(&[(0, 100)], &[(10, 20), (50, 60)]),
        vec![(0, 10), (20, 50), (60, 100)]
    );
}
