#[test]
fn levels_and_frequency_are_labeled_as_reference_evidence() {
    let meta = super::reading_metadata("日本");
    assert_eq!(meta["kanjiLevels"].as_array().unwrap().len(), 2);
    assert!(meta["levelSource"].as_str().unwrap().contains("Unofficial"));
    if let Some(band) = meta["frequencyBand"].as_object() {
        assert_eq!(
            band["max"].as_u64().unwrap() - band["min"].as_u64().unwrap(),
            499
        );
    }
    assert!(
        super::reading_metadata("not-a-japanese-word")["frequencyBand"]
            .is_null()
    );
}
