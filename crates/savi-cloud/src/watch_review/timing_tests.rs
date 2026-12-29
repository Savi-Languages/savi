use super::*;
#[test]
fn untimed_text_has_no_fabricated_span() {
    assert!(valid_text_timing("untimed", 0, 0));
    assert!(!valid_text_timing("untimed", 0, 1000));
    assert!(!valid_text_timing("timed", 0, 0));
    assert!(valid_text_timing("timed", 1000, 2500));
    assert!(!valid_text_timing("estimated", 0, 2000));
}
