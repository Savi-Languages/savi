use super::*;

fn analyzer() -> JaAnalyzer {
    JaAnalyzer::new().expect("embedded IPADIC loads")
}

#[test]
fn registry_builds_japanese_lazily_on_first_get() {
    let reg = AnalyzerRegistry::new();
    // Nothing is loaded until asked; the first get for "ja" builds it.
    let ja = reg.get("ja").expect("ja analyzer builds lazily");
    assert_eq!(ja.lang(), "ja");
    // Cached afterwards — a second get resolves from the cache.
    assert!(reg.get("ja").is_some());
}

#[test]
fn conjugated_verbs_fold_to_dictionary_form() {
    let a = analyzer();
    let lemmas: Vec<String> = a
        .analyze("昨日友達とラーメンを食べた")
        .into_iter()
        .map(|t| t.lemma)
        .collect();
    assert!(lemmas.contains(&"食べる".to_string()), "lemmas: {lemmas:?}");
}

#[test]
fn readings_come_back_in_katakana() {
    let a = analyzer();
    let tokens = a.analyze("容疑者は黙秘を続けています");
    let mokuhi = tokens
        .iter()
        .find(|t| t.lemma == "黙秘")
        .expect("黙秘 found");
    assert_eq!(mokuhi.reading.as_deref(), Some("モクヒ"));
}

#[test]
fn reportable_lemmas_apply_noise_policy_end_to_end() {
    let a = analyzer();
    // 東京 is a proper noun (dropped); 行く is a content verb (kept);
    // に/た are function words (dropped).
    let lemmas: Vec<String> = a
        .reportable_lemmas("東京に行った")
        .into_iter()
        .map(|t| t.lemma)
        .collect();
    assert_eq!(lemmas, vec!["行く".to_string()], "got: {lemmas:?}");
}

#[test]
fn auxiliary_chain_drops_non_independent_verbs() {
    let a = analyzer();
    // 続けています: keep 続ける (自立), drop いる (非自立) + ます (助動詞).
    let lemmas: Vec<String> = a
        .reportable_lemmas("容疑者は黙秘を続けています")
        .into_iter()
        .map(|t| t.lemma)
        .collect();
    assert!(lemmas.contains(&"続ける".to_string()), "got: {lemmas:?}");
    assert!(!lemmas.contains(&"いる".to_string()), "got: {lemmas:?}");
    // 容疑 and 黙秘 are content nouns and must survive; 者 is a suffix.
    assert!(lemmas.contains(&"黙秘".to_string()), "got: {lemmas:?}");
    assert!(!lemmas.contains(&"者".to_string()), "got: {lemmas:?}");
}
