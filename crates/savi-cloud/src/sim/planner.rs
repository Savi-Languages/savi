//! The planner: one call that turns a pile of due vocabulary into a scene.
//! Ported from `packages/ui/src/lib/chat/prompt/planner.ts`.
//!
//! This is the part that makes SV-10 not a chat wrapper. Left to itself a
//! model asked to "use these words" either ignores most of them or writes a
//! stilted vocabulary drill. Committing FIRST to a setting, a goal, a cast
//! and a per-beat word plan — and only then running the turn loop against
//! that commitment — is what lets coverage be steered rather than hoped
//! for.
//!
//! The pool handed over is deliberately much larger than one scene can use,
//! so the planner can pick words that cohere naturally instead of forcing a
//! scene to contain both "customs officer" and "aubergine". Nothing is
//! quota'd: a scene that uses eleven words well beats one that jams in
//! thirty.

mod parsing;
mod prompts;

pub use parsing::{as_persona, parse_planner_reply, parse_scene_brief};
pub use prompts::{planner_shape, planner_system, planner_user};

use super::brevity::{within_budget, BeatBudget};
use super::person::{
    scaffold_language_rule, to_second_person, SECOND_PERSON_RULE,
};
use super::rules::{
    language_rule, rules, HONEST_CONSEQUENCES_RULE, JSON_ONLY_RULE,
    NEVER_WRITE_PLAYER_RULE, NO_COACHING_RULE,
};
use super::types::{
    Direction, PersonaSheet, PlannedBeat, SceneBrief, TargetWord, NARRATOR,
    PLAYER,
};
use crate::llm_json::{as_array, as_text, as_texts, parse_llm_json, Shape};
use fancy_regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::sync::OnceLock;

/// How many NPCs a scene should aim for. Encouraged, not enforced: a market
/// haggle wants one person and an airport counter might want three, and a
/// hard cap would make the planner cut a character the scene needs.
pub const SOFT_NPC_CAP: usize = 5;

/// Completion budget for a brief, and the largest one in the feature.
///
/// It has to be, because `max_tokens` bounds THINKING plus answer on a
/// reasoning model (docs/cloud-api/post-ai-chat.md), and the planner is
/// both the biggest answer here — a title, a setting, a goal, an opening,
/// up to `SOFT_NPC_CAP` full persona sheets, the beats and a 15-30 word
/// lexicon, call it ~900 tokens of JSON — and the hardest think. At 2500 a
/// real session came back cut off mid-beat after 1622 characters: ~480
/// tokens of answer, so ~2000 went to reasoning, and the ceiling deleted
/// the rest of the scene.
///
/// 6000 gives the reasoning ~5x the answer's size before it can starve it.
/// It is a COST bound with room to spare, not a length control — brevity is
/// enforced by the layers that measure the reply.
pub const PLANNER_MAX_TOKENS: u32 = 6000;

/// How long the scene's goal may be.
///
/// NOT `BEAT_BUDGET`. The founder asked for the spoken line's ceiling — two
/// sentences, fifty words — and measuring the goals that prompted the
/// request showed it would have changed nothing: both are ONE sentence of
/// thirty-odd words, and pass 50w/2s untouched. A goal is not a line of
/// dialogue: it sits in the page header above every beat of the scene, and
/// it has to read at a glance. One sentence and twenty words is the budget
/// that separates a readable goal from three rows of chrome.
pub const GOAL_BUDGET: BeatBudget = BeatBudget {
    max_sentences: 1,
    max_words: 20,
    max_cjk_chars: 40,
};

/// What has already happened, for a continuation.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousScene {
    pub brief: SceneBrief,
    pub recent_transcript: String,
    #[serde(default)]
    pub covered: Vec<String>,
    /// The goal is still in play — the scene only ran out of words. Write
    /// fresh beats and fresh vocabulary toward the goal that is already
    /// there, not a new one.
    #[serde(default)]
    pub keep_goal: bool,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default,
)]
#[serde(rename_all = "camelCase")]
pub enum PlanMode {
    #[default]
    New,
    Continue,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannerInput {
    pub target_lang_name: String,
    pub narration_lang_name: String,
    /// The candidate pool — far more than one scene can use.
    #[serde(default)]
    pub pool: Vec<TargetWord>,
    /// A steer from the learner ("something at a pharmacy"), or none.
    #[serde(default)]
    pub request: Option<String>,
    #[serde(default)]
    pub previous: Option<PreviousScene>,
}

/// Is the brief's chrome within the goal's budget?
///
/// The goal sits in the page header on every turn of the scene, so a
/// four-clause goal is three lines of chrome above every beat. Measured in
/// the narration language, which is why it borrows `brevity`'s budget
/// rather than inventing one.
pub fn goal_within_budget(brief: &SceneBrief, narration_lang: &str) -> bool {
    within_budget(&brief.goal, narration_lang, GOAL_BUDGET)
}

/// The second ask, after the goal came back as a paragraph.
pub fn shorter_goal_ask() -> String {
    format!(
        concat!(
            "The \"goal\" was too long. It sits above every line of the ",
            "scene, so it has to read at a glance: ONE sentence, at most {} ",
            "words. Send the same brief again with a shorter goal — the ",
            "same goal, said plainly, with the qualifications dropped — and ",
            "nothing else changed."
        ),
        GOAL_BUDGET.max_words
    )
}

/// Retry a brief that was CUT OFF rather than refused.
///
/// The retry used to send the identical request, which is not a retry: the
/// ceiling that cut the first reply cuts the second one in the same place.
/// Raising `PLANNER_MAX_TOKENS` buys room; this is what to do when even
/// that runs out, and the thing to give up is the brief's SIZE, since the
/// scene can be built from fewer people and fewer beats but not from half a
/// JSON object.
///
/// The cut-off text goes back as the assistant turn deliberately. The model
/// can see exactly where it stopped, which is a far better instruction than
/// any number of words about length.
pub const SMALLER_BRIEF_ASK: &str = concat!(
    "That reply ran out of room before the JSON was finished — you can see ",
    "where it stops. Send the whole brief again, complete, in less space: ",
    "at most two people in \"cast\", at most three \"beats\", and one short ",
    "clause for each of \"role\", \"voice\", \"knows\" and \"wants\". Keep ",
    "\"lexicon\" as generous as before; it is cheap. A smaller scene that ",
    "parses is worth more than a richer one that arrives half-written."
);

#[cfg(test)]
mod tests;
