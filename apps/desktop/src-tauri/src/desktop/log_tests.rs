use super::truncate_for_log;

#[test]
fn truncates_utf8_only_at_a_character_boundary() {
    let line = format!("{}界tail", "a".repeat(499));
    let truncated = truncate_for_log(line, 500);
    assert_eq!(truncated, "a".repeat(499));
    assert!(truncated.len() <= 500);
}
