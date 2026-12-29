use super::*;

#[test]
fn clean_field_strips_html_tags_and_decodes_entities() {
    assert_eq!(clean_field("<b>承認</b>"), "承認");
    assert_eq!(clean_field("黙秘<img src=\"mokuhi.png\">"), "黙秘");
    assert_eq!(clean_field("A&amp;B"), "A&B");
    assert_eq!(clean_field("&quot;引用&#39;"), "\"引用'");
    assert_eq!(clean_field("&lt;3&gt;"), "<3>");
    // &amp; decodes LAST: double-escaped text stays literal.
    assert_eq!(clean_field("&amp;lt;"), "&lt;");
}

#[test]
fn clean_field_strips_furigana_ruby_brackets() {
    assert_eq!(clean_field("漢字[かんじ]"), "漢字");
    // Anki's ruby-separator space before the base segment goes with it.
    assert_eq!(clean_field(" 漢字[かんじ]"), "漢字");
    assert_eq!(clean_field("日本[にほん] 語[ご]"), "日本語");
    assert_eq!(clean_field(" 取[と]り 締[し]まり"), "取り締まり");
}

#[test]
fn clean_field_strips_paren_readings() {
    // Mining decks put the reading in parens after the word/sentence.
    assert_eq!(clean_field("店を出た (みせ を で た)"), "店を出た");
    assert_eq!(clean_field("挿入（そうにゅう）"), "挿入");
    // Unclosed paren drops the remainder.
    assert_eq!(clean_field("黙秘 (もくひ"), "黙秘");
    // Brackets AND parens both go.
    assert_eq!(clean_field("漢字[かんじ]（reading）"), "漢字");
}

#[test]
fn clean_field_strips_sound_tags() {
    assert_eq!(clean_field("[sound:mokuhi.mp3]"), "");
    assert_eq!(clean_field("黙秘[もくひ][sound:mokuhi.mp3]"), "黙秘");
    // A space before a base-less bracket is not a ruby separator; it
    // falls to the final trim instead.
    assert_eq!(clean_field("黙秘 [sound:mokuhi.mp3]"), "黙秘");
}

#[test]
fn clean_field_trims_ascii_fullwidth_and_nbsp_whitespace() {
    assert_eq!(clean_field("　取締役　"), "取締役");
    assert_eq!(clean_field("  弊社\t"), "弊社");
    assert_eq!(clean_field("黙秘&nbsp;"), "黙秘");
}

// ── looks_like_sentence ──────────────────────────────────────────────

#[test]
fn single_words_and_short_phrases_are_not_sentences() {
    assert!(!looks_like_sentence("黙秘"));
    assert!(!looks_like_sentence("取締役会"));
    assert!(!looks_like_sentence("取り締まり"));
    // Exactly 12 chars, no ender: still a (long) word/phrase.
    assert!(!looks_like_sentence("あいうえおかきくけこさし"));
    assert!(!looks_like_sentence(""));
}

#[test]
fn sentence_enders_or_length_flag_sentences() {
    assert!(looks_like_sentence("容疑者は黙秘を続けています。"));
    // 13 chars, no ender — length alone trips the gate.
    assert!(looks_like_sentence("容疑者は黙秘を続けています"));
    assert!(looks_like_sentence("あいうえおかきくけこさしす"));
    // ASCII ender anywhere counts too.
    assert!(looks_like_sentence("It works."));
}

// ── Per-note aggregation ─────────────────────────────────────────────
