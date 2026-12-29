use super::*;

/// Curated grammar notes for Japanese function words — the "categories like
/// ない": particles (助詞), auxiliary/inflectional suffixes (助動詞), and the copula.
/// Hovered on their own these otherwise resolve to noisy noun homonyms (は → 葉
/// "leaf", ない → 地震's rare reading "earthquake"), when the learner needs the
/// GRAMMATICAL role. `(surface, label, one-line function)`. Surfaces with
/// several roles fold them into one note. Lindera already lemmatizes the verb
/// side (できない → でき carries lemma できる), so these notes complete the picture: the
/// verb token shows its dictionary form, the suffix token shows "negative",
/// etc.
const GRAMMAR: &[(&str, &str, &str)] = &[
    // ── Particles (助詞) ──
    (
        "は",
        "Particle",
        "topic marker — \"as for ~\" (pronounced wa)",
    ),
    ("が", "Particle", "subject marker; or \"but ~\""),
    ("を", "Particle", "direct-object marker (pronounced o)"),
    (
        "に",
        "Particle",
        "to / at / in / on — destination, time, indirect object",
    ),
    ("へ", "Particle", "to / toward — direction (pronounced e)"),
    (
        "で",
        "Particle",
        "at / in / by / with — place of action or means; also \
         て-form after voiced sounds",
    ),
    (
        "と",
        "Particle",
        "and / with; quotation \"that ~\"; or \"when / whenever \
         ~\"",
    ),
    ("や", "Particle", "and — a non-exhaustive list"),
    (
        "の",
        "Particle",
        "possessive \"~'s\"; nominalizer; or explanatory ending",
    ),
    ("も", "Particle", "also / too / even"),
    ("か", "Particle", "question marker; or \"or\""),
    ("から", "Particle", "from; or because / since"),
    ("まで", "Particle", "until / as far as"),
    ("より", "Particle", "than; from"),
    ("し", "Particle", "and — listing reasons or facts"),
    ("ば", "Particle", "conditional — \"if ~\""),
    ("のに", "Particle", "even though / despite"),
    ("ので", "Particle", "because / since"),
    ("けど", "Particle", "but / although"),
    ("けれど", "Particle", "but / although"),
    ("でも", "Particle", "but / however; or \"even ~\""),
    ("だけ", "Particle", "only / just"),
    ("しか", "Particle", "only — used with a negative"),
    ("ばかり", "Particle", "only / nothing but; or just (did)"),
    ("など", "Particle", "etc. / and so on"),
    (
        "くらい",
        "Particle",
        "about / approximately; to the extent of",
    ),
    (
        "ぐらい",
        "Particle",
        "about / approximately; to the extent of",
    ),
    ("ほど", "Particle", "to the extent of / about"),
    (
        "って",
        "Particle",
        "casual quotation / topic — \"~ is\" / \"they say ~\"",
    ),
    ("ながら", "Particle", "while ~ing — simultaneous action"),
    (
        "たり",
        "Particle",
        "listing representative actions — \"~ and the like\"",
    ),
    (
        "ね",
        "Particle",
        "sentence-final — seeking agreement, \"right?\"",
    ),
    ("よ", "Particle", "sentence-final — emphasis / informing"),
    (
        "な",
        "Particle",
        "sentence-final emotion; prohibition \"don't ~\" on a \
         plain verb; or な-adjective ending",
    ),
    ("わ", "Particle", "sentence-final — soft assertion"),
    (
        "ぞ",
        "Particle",
        "sentence-final — strong emphasis (masculine)",
    ),
    (
        "ぜ",
        "Particle",
        "sentence-final — emphasis (masculine, casual)",
    ),
    (
        "さ",
        "Particle",
        "sentence-final — casual assertion / filler",
    ),
    // ── Auxiliary / inflectional suffixes (助動詞) + copula ──
    (
        "ない",
        "Auxiliary",
        "negative — \"not ~\" (also the adjective 無い, \"there \
         isn't\")",
    ),
    ("ぬ", "Auxiliary", "negative — \"not ~\" (literary / older)"),
    (
        "ん",
        "Auxiliary",
        "negative — \"not ~\" (casual = ない); or nominalizer (= \
         の)",
    ),
    (
        "た",
        "Auxiliary",
        "past tense — \"~ed\" (or completed / state)",
    ),
    (
        "だ",
        "Copula",
        "\"is / am / are\" (plain); or past = た after voiced sounds",
    ),
    ("です", "Copula", "\"is / am / are\" (polite)"),
    ("でした", "Copula", "\"was / were\" (polite past)"),
    ("である", "Copula", "\"is\" (formal / written)"),
    ("ます", "Auxiliary", "polite verb ending"),
    ("ません", "Auxiliary", "polite negative — \"do not ~\""),
    ("ました", "Auxiliary", "polite past — \"~ed\""),
    ("ましょう", "Auxiliary", "\"let's ~\" (polite volitional)"),
    (
        "れる",
        "Auxiliary",
        "passive \"is ~ed\" or potential \"can ~\"",
    ),
    (
        "られる",
        "Auxiliary",
        "passive / potential / honorific — \"is ~ed\" / \"can \
         ~\"",
    ),
    ("せる", "Auxiliary", "causative — \"make / let ~ do\""),
    ("させる", "Auxiliary", "causative — \"make / let ~ do\""),
    ("たい", "Auxiliary", "desiderative — \"want to ~\""),
    ("たがる", "Auxiliary", "\"wants to ~\" (third person)"),
    (
        "そう",
        "Auxiliary",
        "looks like / seems (~そうだ); or hearsay \"I heard ~\"",
    ),
    (
        "よう",
        "Auxiliary",
        "seems / appears (~ようだ); or volitional \"let's ~\"",
    ),
    ("らしい", "Auxiliary", "seems / apparently / \"I hear ~\""),
    ("みたい", "Auxiliary", "like / seems like / resembles"),
    ("べき", "Auxiliary", "should / ought to"),
    (
        "まい",
        "Auxiliary",
        "negative volitional — \"won't ~ / probably not\"",
    ),
    ("う", "Auxiliary", "volitional — \"let's ~ / I'll ~\""),
    (
        "て",
        "Auxiliary",
        "て-form — connective \"~ and (then)\" / \"-ing\"",
    ),
    (
        "なきゃ",
        "Auxiliary",
        "\"must / have to ~\" (casual, < なければ)",
    ),
    (
        "なくちゃ",
        "Auxiliary",
        "\"must / have to ~\" (casual, < なくては)",
    ),
    (
        "ちゃう",
        "Auxiliary",
        "do completely / unfortunately ~ (casual, < てしまう)",
    ),
    (
        "てる",
        "Auxiliary",
        "~ing / resulting state (casual, < ている)",
    ),
    ("とく", "Auxiliary", "do ~ in advance (casual, < ておく)"),
];

/// A synthesized LEADING dictionary entry for a function word (particle /
/// auxiliary / copula), or `None` when `term` isn't one. Prepended to the
/// lookup so the grammatical role shows before any homonym — the fix for
/// hovering the "categories like ない". Modelled as a normal entry so the popup
/// renders it with no client change.
pub fn grammar_entry(term: &str) -> Option<DictEntry> {
    let (_, label, explanation) =
        GRAMMAR.iter().find(|(form, _, _)| *form == term)?;
    Some(DictEntry {
        kanji: Vec::new(),
        readings: vec![term.to_string()],
        senses: vec![DictSense {
            pos: vec![(*label).to_string()],
            glosses: vec![(*explanation).to_string()],
        }],
    })
}
