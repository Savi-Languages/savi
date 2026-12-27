//! The learner is "you", never "the player". Ported from
//! `packages/ui/src/lib/chat/prompt/person.ts`.
//!
//! A scene is something you are IN. "The player must complete the
//! paperwork" describes a character in a game somebody else is playing — it
//! puts the learner outside the situation the whole feature exists to put
//! them inside, and it is the sentence the planner reaches for by default
//! because the prompt itself has to call them something.
//!
//! Prompt-and-repair, like the beat contract: the rule is stated, and what
//! comes back is fixed anyway. Unlike a beat's shape, no retry — this is
//! cosmetic, the planner is one call per scene, and spending a round trip
//! on a pronoun would be paid on every scene to fix something a
//! substitution already fixes.
//!
//! **English only, and deliberately.** Scaffolding is written in the
//! learner's own language, which is English for both builders today. A
//! French narration would say "le joueur", and catching that would mean a
//! phrase list per language — six lists that drift, the same trap
//! `shape.rs` refuses for speech verbs. The prompt rule covers those; this
//! covers the one we can verify.
//!
//! Lookbehind is why this crate depends on `fancy-regex`: a name must not
//! match inside a longer word, and `\b` will not do it (`\bAna\b` matches
//! the "Ana" in "Ana-María" where `(?<!\p{L})Ana(?!\p{L})` does not).
use fancy_regex::{Captures, Regex};
use std::sync::OnceLock;

/// Third-person mentions of the learner, with the word that follows.
///
/// The trailing group is what makes the agreement fix SAFE: the only verb
/// rewritten is the one directly attached to the subject being replaced. An
/// earlier version ran the fix over the whole string, which would happily
/// de-inflect a word after a "you" that had been there all along.
fn the_player() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\b(the|The|THE)\s+player(s)?\b([ \t]+([A-Za-z']+))?")
            .expect("the-player pattern")
    })
}

/// Verbs that are wrong after "you" once the subject has changed, and what
/// they should be. Irregulars only — the regular case is one rule below.
const IRREGULAR: &[(&str, &str)] = &[
    ("is", "are"),
    ("was", "were"),
    ("has", "have"),
    ("does", "do"),
    ("isn't", "aren't"),
    ("wasn't", "weren't"),
    ("hasn't", "haven't"),
    ("doesn't", "don't"),
];

/// Words that follow "you" and end in `s` without being an inflected verb.
const NOT_A_VERB: &[&str] = &[
    "always",
    "perhaps",
    "sometimes",
    "yourself",
    "yours",
    "was",
    "his",
    "hers",
    "its",
    "this",
    "thus",
    "plus",
    "less",
];

/// Does this text talk about the learner in the third person?
pub fn mentions_the_player(text: &str) -> bool {
    the_player().is_match(text).unwrap_or(false)
}

/// Rewrite third-person mentions of the learner into second person.
///
/// The substitution is the easy half; agreement is the half that goes
/// wrong. "The player needs to sign up" becomes "You needs to sign up"
/// unless the verb that followed the old subject is de-inflected too — so
/// an irregular map handles `is/was/has/does`, and a single regular rule
/// strips the third-person `-s` from the word immediately after. Only
/// immediately after: a verb further along agrees with something else, and
/// reaching for it would start rewriting sentences rather than fixing one.
pub fn to_second_person(text: &str) -> String {
    replace_all(the_player(), text, |c: &Captures| {
        let article = c.get(1).map_or("", |m| m.as_str());
        // Sentence-initial "The" keeps its capital as "You".
        let you = if article == "the" { "you" } else { "You" };
        match (c.get(3), c.get(4)) {
            (Some(_), Some(next)) => {
                format!("{you} {}", deconjugate(next.as_str()))
            }
            _ => you.to_string(),
        }
    })
}

/// The third-person form of a verb, back in the second person.
///
/// Anything that is not recognisably an inflected verb is returned
/// untouched: the word after the subject is often not a verb at all ("hands
/// the player a form", "the player always arrives"), and a wrong edit here
/// is worse than the "the player" it was fixing.
fn deconjugate(word: &str) -> String {
    let lower = word.to_lowercase();
    if let Some((_, fixed)) = IRREGULAR.iter().find(|(k, _)| *k == lower) {
        return match_case(word, fixed);
    }
    // Regular third-person singular: "needs" → "need". Excluded: anything
    // ending "ss" or "us" ("you pass", "you focus" are already correct),
    // and a short list of words that end in s without being verbs.
    if word.chars().count() > 3
        && word.ends_with('s')
        && !word.ends_with("ss")
        && !word.ends_with("us")
        && !NOT_A_VERB.contains(&lower.as_str())
    {
        let mut out = word.to_string();
        out.pop();
        return out;
    }
    word.to_string()
}

fn match_case(from: &str, to: &str) -> String {
    let first = from.chars().next();
    let upper = first.is_some_and(|c| c.is_uppercase());
    if !upper {
        return to.to_string();
    }
    let mut chars = to.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

/// The prompt rule. Stated as the rewrite, because "address the player
/// directly" is the kind of instruction a model agrees with and then writes
/// "the player must" anyway.
pub const SECOND_PERSON_RULE: &str = concat!(
    "Write to the learner as \"you\", never \"the player\" and never their ",
    "name. \"You need to renew your card\", not \"The player needs to renew ",
    "their card\". They are IN this situation, not reading about someone ",
    "who is."
);

/// The rule for what language the scaffolding is written in.
///
/// The title and the goal are chrome — they sit in the page header and the
/// scene list, outside the fiction — so they follow the narration language
/// rather than the target one. That is the learner's own language unless
/// they have deliberately turned on target-language narration, in which
/// case they asked for this too.
pub fn scaffold_language_rule(narration_lang_name: &str) -> String {
    format!(
        concat!(
            "The title, the goal and the opening are written in {n}, and ",
            "ONLY {n} — never in the language being learned, and never a ",
            "mix of the two. They are what the learner reads before the ",
            "scene starts."
        ),
        n = narration_lang_name
    )
}

/// Rewrite a stage direction from the PLAYER's perspective into a
/// CHARACTER's.
///
/// Every narrator line and every other character's gesture is written to
/// the learner: "you" is the player, and a character is a name. That is
/// right for the learner and wrong for the character reading the same text.
/// A model told "you are Martín" and then shown a log where Martín is "he"
/// and "you" is someone else — *"Martín sits up, gripping your wrist"* — has
/// been handed two contradictory identities, and it resolved them the
/// obvious way: asked to help get "him" to the car, Martín's spawn answered
/// as the helper. Observed live, and structural.
///
/// Two substitutions, in this order, because the second would otherwise eat
/// the first's output:
///   1. the player's "you"/"your" → "the player"/"the player's";
///   2. the character's own name → "you"/"your", with the same one-word
///      agreement fix `to_second_person` uses.
///
/// A dangling "he" after a rewritten name stays; the anchor is what
/// matters. English only, like everything else in this file.
pub fn to_character_perspective(text: &str, self_name: &str) -> String {
    static YOURSELF: OnceLock<Regex> = OnceLock::new();
    static YOURS: OnceLock<Regex> = OnceLock::new();
    static YOU: OnceLock<Regex> = OnceLock::new();
    let yourself =
        YOURSELF.get_or_init(|| Regex::new(r"\b(Y|y)ourself\b").unwrap());
    let yours = YOURS.get_or_init(|| Regex::new(r"\b(Y|y)ours?\b").unwrap());
    let you = YOU.get_or_init(|| Regex::new(r"\b(Y|y)ou\b").unwrap());

    let swap = |c: &Captures, upper: &str, lower: &str| {
        if c.get(1).map_or("", |m| m.as_str()) == "Y" {
            upper.to_string()
        } else {
            lower.to_string()
        }
    };
    let mut out =
        replace_all(yourself, text, |c| swap(c, "Themselves", "themselves"));
    out = replace_all(yours, &out, |c| swap(c, "The player's", "the player's"));
    out = replace_all(you, &out, |c| swap(c, "The player", "the player"));

    let name = self_name.trim();
    if name.chars().count() < 2 {
        return out;
    }
    let esc = fancy_regex::escape(name);
    // Possessive first: "Martín's shoulder" → "your shoulder".
    let poss =
        Regex::new(&format!(r"(?<!\p{{L}}){esc}['’]s(?!\p{{L}})")).unwrap();
    let source = out.clone();
    out = replace_all(&poss, &source, |c| {
        let at = c.get(0).map_or(0, |m| m.start());
        if sentence_initial(&source, at) {
            "Your".into()
        } else {
            "your".into()
        }
    });
    // Then the bare name, de-inflecting the verb directly after it.
    let bare = Regex::new(&format!(
        r"(?<!\p{{L}}){esc}(?!\p{{L}})(?:([ \t]+)([A-Za-z']+))?"
    ))
    .unwrap();
    let source = out.clone();
    replace_all(&bare, &source, |c| {
        let at = c.get(0).map_or(0, |m| m.start());
        let you = if sentence_initial(&source, at) {
            "You"
        } else {
            "you"
        };
        match (c.get(1), c.get(2)) {
            (Some(gap), Some(next)) => {
                format!("{you}{}{}", gap.as_str(), deconjugate(next.as_str()))
            }
            _ => you.to_string(),
        }
    })
}

fn sentence_initial(s: &str, offset: usize) -> bool {
    static END: OnceLock<Regex> = OnceLock::new();
    if offset == 0 {
        return true;
    }
    let re = END.get_or_init(|| Regex::new(r"[.!?]\s+$").unwrap());
    re.is_match(&s[..offset]).unwrap_or(false)
}

/// `fancy_regex::Regex::replace_all` takes a `Replacer`, and a closure that
/// returns `String` is not one — so the loop is written out once here
/// rather than at each of the five call sites above.
fn replace_all<F>(re: &Regex, text: &str, mut f: F) -> String
where
    F: FnMut(&Captures) -> String,
{
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for caps in re.captures_iter(text) {
        let Ok(caps) = caps else { break };
        let Some(whole) = caps.get(0) else { continue };
        out.push_str(&text[last..whole.start()]);
        out.push_str(&f(&caps));
        last = whole.end();
    }
    out.push_str(&text[last..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // Ported case-for-case from `prompt/person.test.ts`. The morphology is
    // the part a reimplementation gets wrong quietly, so every assertion
    // the TS made is made here against the same strings.

    #[test]
    fn rewrites_the_sentence_that_prompted_this() {
        // Verbatim from a real scene header.
        assert_eq!(
            to_second_person(concat!(
                "The player needs to sign up for a training course and get ",
                "a clear understanding of the process."
            )),
            concat!(
                "You need to sign up for a training course and get a clear ",
                "understanding of the process."
            )
        );
    }

    #[test]
    fn fixes_agreement_which_a_substitution_gets_wrong() {
        // "You needs" is worse than what it replaced.
        for (from, to) in [
            ("The player has a ticket.", "You have a ticket."),
            ("The player is at the counter.", "You are at the counter."),
            ("The player wants a refund.", "You want a refund."),
            (
                "The player doesn't know the price.",
                "You don't know the price.",
            ),
        ] {
            assert_eq!(to_second_person(from), to, "{from}");
        }
    }

    #[test]
    fn leaves_a_modal_alone_it_never_agreed_anyway() {
        for (from, to) in [
            (
                "The player must complete the paperwork.",
                "You must complete the paperwork.",
            ),
            (
                "The player should ask for a receipt.",
                "You should ask for a receipt.",
            ),
        ] {
            assert_eq!(to_second_person(from), to, "{from}");
        }
    }

    #[test]
    fn keeps_the_capital_where_the_sentence_had_one() {
        assert_eq!(to_second_person("Then the player pays."), "Then you pay.");
        assert_eq!(to_second_person("The player pays."), "You pay.");
    }

    #[test]
    fn handles_the_learner_as_an_object_not_only_a_subject() {
        assert_eq!(
            to_second_person("She hands the player a form."),
            "She hands you a form."
        );
    }

    #[test]
    fn only_touches_the_word_immediately_after() {
        // A verb further along agrees with something else; reaching for it
        // would start rewriting sentences rather than fixing one.
        assert_eq!(
            to_second_person(
                "The player waits while the clerk checks the screen."
            ),
            "You wait while the clerk checks the screen."
        );
    }

    #[test]
    fn does_not_de_inflect_a_word_that_is_not_a_verb() {
        assert_eq!(
            to_second_person("The player always arrives late."),
            "You always arrives late."
        );
        assert_eq!(
            to_second_person("The player pass the desk."),
            "You pass the desk."
        );
    }

    #[test]
    fn leaves_text_that_never_mentioned_the_player_untouched() {
        let clean =
            "You are at the community centre. The receptionist looks up.";
        assert_eq!(to_second_person(clean), clean);
        assert!(!mentions_the_player(clean));
    }

    #[test]
    fn does_not_rewrite_an_unrelated_player() {
        // A CD player is not the learner.
        let s = "A music player sits on the counter.";
        assert_eq!(to_second_person(s), s);
    }

    #[test]
    fn never_touches_a_you_that_was_already_there() {
        // The agreement fix applies ONLY to the verb attached to the
        // subject it just replaced. Run over the whole string it would
        // de-inflect words in sentences it had no business editing.
        assert_eq!(
            to_second_person(
                "You press the bell. The clerk looks up and the player waits."
            ),
            "You press the bell. The clerk looks up and you wait."
        );
    }

    #[test]
    fn is_idempotent() {
        let once = to_second_person("The player needs a card.");
        assert_eq!(to_second_person(&once), once);
    }

    #[test]
    fn detects_what_it_rewrites() {
        assert!(mentions_the_player("The player waits."));
        assert!(mentions_the_player("the player waits."));
        assert!(!mentions_the_player("You wait."));
    }

    // The log every character reads is written to the LEARNER. Turned
    // around, a model told "you are Martín" reads a log where Martín is
    // "he" and "you" is somebody else — and answers as somebody else.

    #[test]
    fn turns_the_players_you_into_the_player() {
        assert_eq!(
            to_character_perspective("turns to face you", "Rosa"),
            "turns to face the player"
        );
        assert_eq!(
            to_character_perspective("gripping your wrist", "Rosa"),
            "gripping the player's wrist"
        );
        assert_eq!(
            to_character_perspective("You open the door", "Rosa"),
            "The player open the door"
        );
    }

    #[test]
    fn turns_the_readers_own_name_into_you_with_agreement() {
        assert_eq!(
            to_character_perspective(
                "Martín turns his face to the wall",
                "Martín"
            ),
            "You turn his face to the wall"
        );
        assert_eq!(
            to_character_perspective("Martín's shoulder tenses", "Martín"),
            "Your shoulder tenses"
        );
        assert_eq!(
            to_character_perspective("nods at Martín", "Martín"),
            "nods at you"
        );
    }

    #[test]
    fn does_both_in_the_order_that_keeps_them_apart() {
        // The line that produced the slip. "you" here is the player; Martín
        // is the reader. Run the other way round, the new "you" would
        // become "the player" and the reader would vanish from their own
        // log.
        assert_eq!(
            to_character_perspective(
                "Martín sits up slightly, eyes wide, gripping your wrist",
                "Martín"
            ),
            "You sit up slightly, eyes wide, gripping the player's wrist"
        );
        assert_eq!(
            to_character_perspective(
                "Rosa nods and moves toward Martín, but he sits up",
                "Martín"
            ),
            "Rosa nods and moves toward you, but he sits up"
        );
    }

    #[test]
    fn leaves_other_names_and_a_name_inside_a_word_alone() {
        assert_eq!(
            to_character_perspective("Rosa takes the thermometer", "Martín"),
            "Rosa takes the thermometer"
        );
        // The lookbehind case: `\bAna\b` would match inside "Mariana".
        assert_eq!(
            to_character_perspective("Mariana waves", "Ana"),
            "Mariana waves"
        );
    }

    #[test]
    fn capitalises_at_the_start_of_a_sentence() {
        assert_eq!(
            to_character_perspective("She nods. Martín looks away.", "Martín"),
            "She nods. You look away."
        );
    }
}
