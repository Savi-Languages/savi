use super::*;
#[test]
fn alignment_limits() {
    let mut b = AlignBody {
        id: uuid::Uuid::new_v4().to_string(),
        lang: "ja".into(),
        model: "small".into(),
        sentences: vec!["猫。".into()],
        audio_base64: "".into(),
    };
    assert!(b.validate().is_ok());
    b.model = "../../escape".into();
    assert!(b.validate().is_err());
}
#[test]
fn completed_alignment_removes_private_inputs_but_keeps_resume_results() {
    let temp = tempfile::tempdir().unwrap();
    for name in ["audio", "request.json", "worker.py", "worker.log"] {
        std::fs::write(temp.path().join(name), b"private").unwrap();
    }
    std::fs::write(temp.path().join("status.json"), br#"{"state":"done"}"#)
        .unwrap();
    std::fs::write(temp.path().join("result.json"), br#"{"sentences":[]}"#)
        .unwrap();
    cleanup_job_inputs(temp.path());
    for name in ["audio", "request.json", "worker.py", "worker.log"] {
        assert!(!temp.path().join(name).exists());
    }
    assert!(temp.path().join("status.json").is_file());
    assert!(temp.path().join("result.json").is_file());
}
#[test]
fn anki_identity_and_escaping() {
    let b = AnkiBody {
        episode_id: format!("reading:{}:0", uuid::Uuid::new_v4()),
        line_text: "猫。".into(),
        term: "猫".into(),
        reading: None,
        deck: "savi".into(),
        card_type: "word".into(),
        audio_base64: None,
    };
    assert!(b.validate().is_ok());
    assert_eq!(card_id("a", &b), card_id("a", &b));
    assert_ne!(card_id("a", &b), card_id("b", &b));
    assert_eq!(html("<script>"), "&lt;script&gt;");
    let mut other = b.clone();
    other.deck = "Other".into();
    assert_ne!(card_id("a", &b), card_id("a", &other));
}
