//! Prompt rules, as composable constants. Ported verbatim from
//! `packages/ui/src/lib/chat/prompt/rules.ts`.
//!
//! Every rule here is a lesson from the aviation sim's SKILL.md, restated
//! for a language scene. They live in one file, exported individually,
//! because the planner / character / orchestrator prompts need overlapping
//! subsets and six hand-copied paraphrases would drift into six different
//! games.
//!
//! Note what is NOT here: brevity is stated, but it is not ENFORCED here. A
//! prompt rule is the fourth line of defence (see `brevity.rs`); writing a
//! more emphatic sentence is not a mechanism.
//!
//! The text is byte-for-byte what the web bundle sent, and a test in
//! `sim/tests.rs` pins each string against the TS source it came from — a
//! port that "says the same thing" is a different prompt, and the whole
//! point of moving these was to stop them drifting per host.
use super::types::LearnerAct;

/// Sentences and words a single beat may run to. Mirrors `BEAT_BUDGET` in
/// `brevity.ts`, which is the layer that MEASURES; this is only the number
/// the prompt quotes.
pub const BEAT_MAX_SENTENCES: usize = 2;
pub const BEAT_MAX_WORDS: usize = 50;

pub const ONE_BEAT_RULE: &str = concat!(
    "Give ONE beat and then stop: a short line, an action, or both. Never ",
    "continue past it, never play out several exchanges at once."
);

pub const NEVER_WRITE_PLAYER_RULE: &str = concat!(
    "Never write the player's words, decisions or actions. Never narrate ",
    "what they do next. Stop and let them answer."
);

/// Speech belongs in one field and only one field.
///
/// `shape.rs` catches a QUOTED line in the wrong place structurally,
/// because a quotation mark is unambiguous. Reported speech has no such
/// signature — "asks if you need a library card" is a perfectly ordinary
/// sentence — so this is one of the few places where the prompt is
/// genuinely the mechanism and not merely the fourth line of defence.
/// Stated as a concrete rewrite because "don't paraphrase" is the kind of
/// instruction models agree with and then ignore.
pub const NO_REPORTED_SPEECH_RULE: &str = concat!(
    "Never describe, quote, summarise or preview what is said. Not \"she ",
    "asks if you need a card\", not \"he explains the price\", not \"and ",
    "then says hello\" — those are speech, and speech has its own field. ",
    "Describe only what a body does: hands something over, looks up, ",
    "frowns, points. If you find yourself writing a verb of speaking, ",
    "delete the whole clause."
);

pub const NO_COACHING_RULE: &str = concat!(
    "Never teach, correct, hint, or offer options. You are not a tutor and ",
    "there is no menu. If the player says something odd, wrong, or ",
    "incomprehensible, react as this person really would — confusion, ",
    "impatience, a repeated question — and let the consequence stand."
);

pub const HONEST_CONSEQUENCES_RULE: &str = concat!(
    "Consequences are honest. The right thing said gets the right result; ",
    "the wrong thing gets the wrong one. Do not rescue the player from a ",
    "mistake, and do not manufacture obstacles they did not earn."
);

/// Against the conversational reset.
///
/// `KNOWLEDGE_RULE` says what you know; this says what to do with it. A
/// character can hold the whole transcript and still open with "is
/// everything all right?" — knowing something and acting as though you know
/// it are different instructions, and only the first was ever given.
pub const MOVE_FORWARD_RULE: &str = concat!(
    "The conversation has already happened. Never re-greet, never ask what ",
    "you have already been told, and never re-offer help the player has ",
    "already accepted. Take what they just said as given and move it ON: ",
    "the next thing this person would actually do about it."
);

pub const KNOWLEDGE_RULE: &str = concat!(
    "You know only what you have personally seen or been told in the ",
    "transcript below, plus your own background. If you were not there for ",
    "something, you do not know it. Never reveal information you were not ",
    "given."
);

pub const JSON_ONLY_RULE: &str = concat!(
    "Reply with a single JSON object and nothing else: no prose before or ",
    "after, no markdown fence."
);

/// Interpolated, so it is a function rather than a constant.
pub fn brevity_rule() -> String {
    format!(
        concat!(
            "Keep speech to at most {} sentences and roughly {} words. Real ",
            "people say a few words and wait. A paragraph is always wrong ",
            "here."
        ),
        BEAT_MAX_SENTENCES, BEAT_MAX_WORDS
    )
}

/// How the two languages divide up.
///
/// Speech is ALWAYS the target language — that is the practice. Stage
/// directions are the learner's choice, since narration is scaffolding
/// rather than the exercise, and forcing it into the target language raises
/// difficulty in a way that has nothing to do with speaking.
pub fn language_rule(
    target_lang_name: &str,
    narration_lang_name: &str,
) -> String {
    format!(
        concat!(
            "All spoken dialogue must be in {t}, and ONLY {t} — never ",
            "translate it, never gloss it, never put {n} in a character's ",
            "mouth. Stage directions and narration are written in {n}."
        ),
        t = target_lang_name,
        n = narration_lang_name
    )
}

/// Compose rules into a system message body.
pub fn rules(lines: &[&str]) -> String {
    lines
        .iter()
        .filter(|l| !l.trim().is_empty())
        .copied()
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// How one learner act is described TO a model.
///
/// Shared by the orchestrator and character prompts so a combined say-and-do
/// beat reads the same to both — a character that heard only the speech
/// would react to half of what happened. Quoted deliberately: it delimits
/// the learner's words from the frame around them, which matters most when
/// what they said is itself a fragment.
pub fn describe_act(act: &LearnerAct) -> String {
    let (text, did, did_first) = match act {
        LearnerAct::Action { text } => return format!("does: {text}"),
        LearnerAct::Speech {
            text,
            did,
            did_first,
        } => (text, did, did_first),
    };
    let said = format!("says: \"{text}\"");
    let did = did.as_deref().unwrap_or("").trim();
    if did.is_empty() {
        return said;
    }
    // In the order it happened. A character told "does X, and says Y" reacts
    // to a different beat from one told "says Y, and does X" — which is the
    // whole reason the composer records which box was filled first.
    if did_first.unwrap_or(false) {
        format!("does: {did}, and at the same time {said}")
    } else {
        format!("{said}, and at the same time does: {did}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_drops_blank_lines_and_double_spaces_the_rest() {
        assert_eq!(rules(&["one", "", "   ", "two"]), "one\n\ntwo");
    }

    #[test]
    fn the_language_rule_names_each_language_in_its_place() {
        let r = language_rule("Spanish", "English");
        assert!(r.contains("must be in Spanish, and ONLY Spanish"));
        assert!(r.contains("never put English in a character's mouth"));
        assert!(r.contains("narration are written in English."));
    }

    #[test]
    fn the_brevity_rule_quotes_the_budget_it_does_not_enforce() {
        let r = brevity_rule();
        assert!(r.contains("at most 2 sentences"));
        assert!(r.contains("roughly 50 words"));
    }

    #[test]
    fn an_act_is_described_in_the_order_it_happened() {
        let speech =
            |did: Option<&str>, first: Option<bool>| LearnerAct::Speech {
                text: "buenos días".into(),
                did: did.map(Into::into),
                did_first: first,
            };
        assert_eq!(describe_act(&speech(None, None)), "says: \"buenos días\"");
        // Order is the point: these two are different beats, and a
        // character told the wrong one reacts to the wrong thing.
        assert_eq!(
            describe_act(&speech(Some("waves"), Some(false))),
            "says: \"buenos días\", and at the same time does: waves"
        );
        assert_eq!(
            describe_act(&speech(Some("waves"), Some(true))),
            "does: waves, and at the same time says: \"buenos días\""
        );
        // A `did` of whitespace is no `did` at all, not an empty clause.
        assert_eq!(
            describe_act(&speech(Some("   "), Some(true))),
            "says: \"buenos días\""
        );
        assert_eq!(
            describe_act(&LearnerAct::Action {
                text: "hands over a passport".into()
            }),
            "does: hands over a passport"
        );
    }
}
