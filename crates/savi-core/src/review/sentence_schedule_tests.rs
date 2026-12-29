use super::*;
#[test]
fn explicit_sentence_grades_adapt_without_word_exposure() {
    let first = grade_sentence(None, 3, 1_000);
    let due = due_at_ms(&first);
    let second = grade_sentence(Some(first), 3, due);
    assert!(second.stability > first.stability);
    assert_eq!(second.reviews, 2);
    let lapse = grade_sentence(Some(second), 1, due_at_ms(&second));
    assert!(lapse.stability < second.stability);
}
