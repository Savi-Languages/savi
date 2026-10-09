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

fn pool_lines(pool: &[TargetWord]) -> String {
    pool.iter()
        .map(|w| {
            let elicit = if w.direction == Direction::Production {
                " [aim to elicit]"
            } else {
                ""
            };
            format!("- {} ({}){elicit}", w.lemma, w.gloss)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The system message. Split out so a test can read it without building a
/// whole request.
pub fn planner_system(input: &PlannerInput) -> String {
    let opener = format!(
        concat!(
            "You are the designer of a short, playable roleplay scene for ",
            "someone learning {}. You design it; you do not act it out."
        ),
        input.target_lang_name
    );
    let populate = format!(
        concat!(
            "Populate the place for realism. A real airport, clinic or town ",
            "hall has several people in it: whoever you first speak to, ",
            "whoever they send you on to, someone else waiting. Two or ",
            "three characters is normal, {SOFT_NPC_CAP} is the ceiling, and ",
            "one is right only when the situation genuinely contains one ",
            "person — a phone call, a doorstep."
        ),
        SOFT_NPC_CAP = SOFT_NPC_CAP
    );
    rules(&[
        &opener,
        &language_rule(&input.target_lang_name, &input.narration_lang_name),
        NEVER_WRITE_PLAYER_RULE,
        NO_COACHING_RULE,
        HONEST_CONSEQUENCES_RULE,
        SECOND_PERSON_RULE,
        &scaffold_language_rule(&input.narration_lang_name),
        // Was "ordinary… everyday friction", which produced counters and
        // queues and then more counters and more queues. The bound that
        // matters is REAL, not COMMON: a burst pipe and a lost passport
        // are things people genuinely deal with, they are far more
        // interesting to play, and the language they demand is not the
        // language of a ticket window.
        concat!(
            "The scene must be a situation a real person genuinely ends up ",
            "in, but not necessarily a common one. "
        ),
        concat!(
            "Some everyday examples include: A grocery store visit, a phone ",
            "call to book an appointment, an annual checkup, "
        ),
        concat!(
            "a car maintenance, searching for where to buy a certain item, ",
            "and a night at the bar. "
        ),
        concat!(
            "But don't limit yourself to them. Also consider emergency/rare ",
            "situations: a lost passport, a minor injury, a major injury, "
        ),
        concat!(
            "accidentally getting caught in the front line, a plane crash, ",
            "a car crash, a minor collision/scraping, a hospital waiting ",
            "room, "
        ),
        concat!(
            "a misunderstanding with a neighbor, getting pulled over by the ",
            "police, getting harassed by the police for no reason, and ",
            "getting caught in a hurricane. "
        ),
        concat!(
            "The above examples are not exhaustive, and you are encouraged ",
            "to brainstorm creative options. Rare and urgent is welcome, ",
            "and often better. "
        ),
        concat!(
            "What is out of bounds is the unreal: no adventure, no fantasy, ",
            "no thriller. Nothing the learner could not plausibly walk into ",
            "next month."
        ),
        concat!(
            "Vary. If you have set a scene at a service counter, set the ",
            "next one somewhere else entirely."
        ),
        // Was "fewer if the situation doesn't need as many. Only include a
        // character the scene genuinely needs" — two sentences of
        // minimising against one number, and it produced a cast of one
        // nearly every time. An airport with a single official in it is
        // not a plausible airport, and a one-NPC scene cannot do the thing
        // this design rests on: being sent to somebody else, and having to
        // explain yourself twice.
        &populate,
        JSON_ONLY_RULE,
    ])
}

/// The JSON shape the reply must take.
///
/// Every value here is ONE logical line, which matters: this is an example
/// of the JSON the model should send, and the 80-column sweep briefly
/// turned it into something that was not JSON at all (see the commit). The
/// `concat!` pieces join without a newline, so the source wraps and the
/// prompt does not.
pub fn planner_shape(narration_lang_name: &str) -> String {
    let n = narration_lang_name;
    let w = GOAL_BUDGET.max_words;
    format!(
        concat!(
            "{{\n",
            "  \"title\": \"<short name for the scene, in {n}>\",\n",
            "  \"setting\": \"<one sentence, {n}>\",\n",
            "  \"goal\": \"<what YOU — addressing the learner — are ",
            "trying to achieve, {n}. ONE sentence, at most {w} words — it ",
            "sits above every line of the scene. Concrete enough to say ",
            "plainly whether it happened>\",\n",
            "  \"opening\": \"<the situation you find yourself in, ",
            "addressed to the learner as \"you\", {n}, 2 sentences ",
            "max>\",\n",
            "  \"present\": [\"<ids of the cast members who are WITH the ",
            "learner as the scene opens — not the ones who arrive ",
            "later>\"],\n",
            "  \"cast\": [\n",
            "    {{\n",
            "      \"id\": \"<lowercase-slug>\",\n",
            "      \"name\": \"<name>\",\n",
            "      \"role\": \"<what they are in this scene>\",\n",
            "      \"voice\": \"<how they speak, a few words>\",\n",
            "      \"knows\": \"<what they know at the start, one ",
            "sentence>\",\n",
            "      \"wants\": \"<what they want, one sentence>\"\n",
            "    }}\n",
            "  ],\n",
            "  \"beats\": [\n",
            "    {{ \"intent\": \"<what happens in this beat, one line, ",
            "written from the SCENE's side — what a character does or what ",
            "the world does, never the player's line>\", \"pull\": ",
            "[\"<lemma>\", \"...\"] }}\n",
            "  ],\n",
            "  \"targets\": [\"<every lemma you actually committed to ",
            "across the beats>\"],\n",
            "  \"lexicon\": [\"<every lemma from the list above that could ",
            "plausibly come up in THIS situation — as many as genuinely ",
            "belong, typically 15–30. Include the targets>\"]\n",
            "}}"
        ),
        n = n,
        w = w
    )
}

fn planner_vocab(pool: &[TargetWord]) -> String {
    if pool.is_empty() {
        return concat!(
            "No words are due for this learner right now. Write the scene ",
            "without a vocabulary: leave \"lexicon\" and \"targets\" empty ",
            "and give every beat an empty \"pull\". Do not invent words."
        )
        .to_string();
    }
    format!(
        concat!(
            "Words this learner owes review on. Choose the ones that fit ",
            "ONE coherent situation and can appear naturally; ignore the ",
            "rest. There is no quota and no minimum — a scene that uses ",
            "eleven of them well is better than one that forces in thirty. ",
            "Words marked [aim to elicit] are ones the learner should be ",
            "pushed to SAY; the others they mainly need to understand.\n",
            "\n",
            "Two lists come out of this, and they do different jobs.\n",
            "\n",
            "\"pull\" (per beat) and \"targets\" are the words you build ",
            "the scene AROUND. How many you commit to is how many the scene ",
            "has to land before it is done — so commit to what it will ",
            "actually REACH. Put the words you care about in the EARLY ",
            "beats: a scene that plants six words and lands all six is ",
            "worth more than one that plans thirteen and reaches four.\n",
            "\n",
            "\"lexicon\" is wider: every word from the list that could ",
            "plausibly come up in this situation, whether or not you ",
            "planned a beat for it. The characters see it as their register ",
            "— words to prefer when they would naturally reach for one — ",
            "and any of them landing counts toward the scene. Be generous ",
            "here and honest: a word that belongs at a pharmacy counter ",
            "goes in; a word that would have to be dragged there stays ",
            "out.\n",
            "\n",
            "{}"
        ),
        pool_lines(pool)
    )
}

fn planner_task(input: &PlannerInput, mode: PlanMode) -> String {
    let Some(prev) = input
        .previous
        .as_ref()
        .filter(|_| mode == PlanMode::Continue)
    else {
        return match input.request.as_deref().map(str::trim) {
            Some(r) if !r.is_empty() => {
                format!("The player asked for: {r}")
            }
            _ => {
                "Pick the situation yourself, from the vocabulary.".to_string()
            }
        };
    };
    let lead = if prev.keep_goal {
        concat!(
            "This scene is still in progress and its goal is UNCHANGED — ",
            "the player has not reached it yet. What has run out is the ",
            "vocabulary: every word offered so far has come up. Write fresh ",
            "beats that move the same goal forward from where the story is ",
            "now, and a fresh lexicon of words that fit those beats. Send ",
            "the goal back exactly as it is."
        )
    } else {
        concat!(
            "The player wants this scene to keep going rather than end. ",
            "Extend it: same setting and cast unless the story has ",
            "genuinely moved, a NEW goal that follows from what just ",
            "happened, and fresh beats. Do not repeat beats they have ",
            "already played."
        )
    };
    let covered = if prev.covered.is_empty() {
        "(none yet)".to_string()
    } else {
        prev.covered.join(", ")
    };
    format!(
        concat!(
            "{lead}\n",
            "\n",
            "Scene so far — \"{title}\": {setting}\n",
            "Goal that was in play: {goal}\n",
            "Recent transcript:\n",
            "{transcript}\n",
            "\n",
            "Already used, so prefer other words: {covered}"
        ),
        lead = lead,
        title = prev.brief.title,
        setting = prev.brief.setting,
        goal = prev.brief.goal,
        transcript = prev.recent_transcript,
        covered = covered
    )
}

/// The user message: vocabulary, the task, and the shape to reply in.
pub fn planner_user(input: &PlannerInput, mode: PlanMode) -> String {
    format!(
        "{}\n\n{}\n\nReply with exactly this shape:\n{}",
        planner_vocab(&input.pool),
        planner_task(input, mode),
        planner_shape(&input.narration_lang_name)
    )
}

// ── Parsing ─────────────────────────────────────────────────────────────

fn slugify(s: &str) -> String {
    static NON_ALNUM: OnceLock<Regex> = OnceLock::new();
    let re = NON_ALNUM.get_or_init(|| Regex::new(r"[^a-z0-9]+").unwrap());
    let lower = s.to_lowercase();
    let dashed = re.replace_all(&lower, "-").to_string();
    dashed.trim_matches('-').to_string()
}

/// One persona sheet, from whichever prompt produced it.
///
/// Public because the NARRATOR writes these too, for someone who arrives
/// mid-scene. One parser means one slugifier and one set of reserved-id
/// rules; two would drift, and the id is a record key.
pub fn as_persona(v: &serde_json::Value) -> Option<PersonaSheet> {
    if !v.is_object() {
        return None;
    }
    let id = as_text(v.get("id"))?;
    let name = as_text(v.get("name"))?;
    Some(PersonaSheet {
        // Slugify: the id becomes a record key and appears in prompts, so a
        // stray space or capital would make two spellings of the same
        // character.
        id: slugify(&id),
        name,
        role: as_text(v.get("role")).unwrap_or_default(),
        voice: as_text(v.get("voice")).unwrap_or_default(),
        knows: as_text(v.get("knows")).unwrap_or_default(),
        wants: as_text(v.get("wants")).unwrap_or_default(),
    })
}

fn as_beat(v: &serde_json::Value) -> Option<PlannedBeat> {
    let intent = as_text(v.get("intent"))?;
    Some(PlannedBeat {
        intent,
        pull: as_texts(v.get("pull")),
    })
}

/// Articles in the languages this repo plans scenes in.
const LEADING_ARTICLES: &[&str] = &[
    "el", "la", "los", "las", "un", "una", "unos", "unas", "lo", "le", "les",
    "du", "de", "des", "the", "an?", "der", "die", "das", "il", "lo", "gli",
    "o", "os", "as",
];

/// Leading articles and determiners, for the handful of languages a pool
/// can currently be in. Only ever used to try a SECOND lookup — a word is
/// never rewritten unless the stripped form is itself in the pool.
fn leading_article() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(&format!(r"(?i)^(?:{})\s+", LEADING_ARTICLES.join("|")))
            .unwrap()
    })
}

/// Every lemma the pool actually holds, lowercased.
fn lemma_index(pool: &[TargetWord]) -> BTreeSet<String> {
    pool.iter()
        .map(|w| w.lemma.trim().to_lowercase())
        .filter(|k| !k.is_empty())
        .collect()
}

/// The pool lemma a planner's word meant, or `None` if it meant none.
///
/// Coverage matches by LEMMA, against the lemma `/v2/gloss` resolves a
/// surface to. So a "target" that is not a pool lemma is not merely
/// uncounted — it can never be counted, by anything, ever — offered to a
/// character on every turn for nothing, and counted for nobody.
///
/// The planner is asked for lemmas and mostly obliges, but "el formulario"
/// for `formulario` and "hacer una reserva" for `reserva` are the kind of
/// thing a model writes without noticing, and both are silently fatal. So
/// each pull is resolved back to the pool, and anything that resolves to
/// nothing is dropped — a word that cannot count is not a word to offer.
fn resolve_target(raw: &str, idx: &BTreeSet<String>) -> Option<String> {
    let word = raw.trim().to_lowercase();
    if word.is_empty() {
        return None;
    }
    if idx.contains(&word) {
        return Some(word);
    }
    let bare = leading_article().replace(&word, "").trim().to_string();
    if idx.contains(&bare) {
        return Some(bare);
    }
    // A phrase names one pool word plus scaffolding around it.
    bare.split_whitespace()
        .find(|t| idx.contains(&t.to_string()))
        .map(|t| t.to_string())
}

/// Validate a planner reply into a brief, or `None` to retry.
///
/// A brief is not salvageable the way a stray dialogue line is: everything
/// downstream reads it, so a half-parsed one would produce a scene with no
/// goal or no cast. Fail and let the caller ask again.
///
/// `pool: None` — no pool to check against (tests; a stored brief on the
/// resume path is already whatever it is) — passes words through. An EMPTY
/// pool is different and must not: a scene planned before the review
/// session had loaded got a pool of `[]`, the planner invented words in the
/// narration language ("burst", "pipe", "water"), and because an empty pool
/// was treated as no pool they went through unchecked — twenty-one English
/// "lemmas" no Spanish gloss could ever match, and a counter at 0 for the
/// life of the scene. With an empty pool every word resolves to nothing,
/// which is the truth.
pub fn parse_scene_brief(
    value: &serde_json::Value,
    pool: Option<&[TargetWord]>,
) -> Option<SceneBrief> {
    if !value.is_object() {
        return None;
    }
    let idx = pool.map(lemma_index);
    let target = |raw: &str| -> Option<String> {
        match idx.as_ref() {
            Some(idx) => resolve_target(raw, idx),
            None => {
                let t = raw.trim().to_lowercase();
                (!t.is_empty()).then_some(t)
            }
        }
    };

    let cast: Vec<PersonaSheet> = as_array(value.get("cast"))
        .iter()
        .filter_map(as_persona)
        // Drop any character claiming a RESERVED id. Observed live: asked
        // for the cast, a model listed `player` among them — reading "who
        // is in this scene" rather than "who do you voice". Left in, that
        // persona would take over the learner's own transcript channel, and
        // the orchestrator naming it as a speaker would spawn a call that
        // writes the player's lines — the one thing every prompt in this
        // feature forbids. Structurally impossible is better than
        // forbidden.
        .filter(|p| p.id != PLAYER && p.id != NARRATOR)
        .collect();
    // Pulls are resolved to pool lemmas HERE, so the steer and the starting
    // coverage are reading the same strings coverage will be matched
    // against.
    let beats: Vec<PlannedBeat> = as_array(value.get("beats"))
        .iter()
        .filter_map(as_beat)
        .map(|b| PlannedBeat {
            pull: b.pull.iter().filter_map(|p| target(p)).collect(),
            ..b
        })
        .collect();
    let goal = as_text(value.get("goal"));
    let opening = as_text(value.get("opening"));

    // A scene with nobody in it, no goal, or no opening is not a scene.
    let (goal, opening) = match (goal, opening) {
        (Some(g), Some(o)) if !cast.is_empty() => (g, o),
        _ => return None,
    };

    // Trust the beats over the `targets` list: a model that names a word in
    // `targets` but never plans a beat for it has not actually committed to
    // it, and coverage would then permanently report it missing.
    let mut planned: Vec<String> = Vec::new();
    for b in &beats {
        for p in &b.pull {
            if !planned.contains(p) {
                planned.push(p.clone());
            }
        }
    }

    // Resolved against the pool the same way, for the same reason: a lemma
    // coverage cannot match is a word that can never count.
    let mut lexicon: Vec<String> = Vec::new();
    for raw in as_texts(value.get("lexicon")) {
        if let Some(lemma) = target(&raw) {
            if !lexicon.contains(&lemma) {
                lexicon.push(lemma);
            }
        }
    }

    // Who is there at the curtain. Filtered to the cast; absent means all.
    let present = value.get("present").filter(|v| !v.is_null()).map(|v| {
        as_texts(Some(v))
            .iter()
            .map(|s| slugify(s))
            .filter(|s| cast.iter().any(|c| &c.id == s))
            .collect::<Vec<_>>()
    });

    // Every string the learner reads is addressed TO them. The prompt asks
    // for this and the planner still writes "The player must…" often enough
    // to be the first thing you notice about a scene — so it is fixed here
    // as well, where a substitution costs nothing and no round trip.
    Some(SceneBrief {
        title: to_second_person(
            &as_text(value.get("title")).unwrap_or_else(|| "Scene".into()),
        ),
        setting: to_second_person(
            &as_text(value.get("setting")).unwrap_or_default(),
        ),
        goal: to_second_person(&goal),
        opening: to_second_person(&opening),
        cast,
        beats,
        targets: planned,
        lexicon,
        present,
    })
}

pub fn parse_planner_reply(
    text: &str,
    pool: Option<&[TargetWord]>,
) -> Option<SceneBrief> {
    parse_llm_json(text, Shape::Object, |v| parse_scene_brief(v, pool))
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
mod tests {
    use super::*;
    use serde_json::json;

    // Ported case-for-case from `prompt/planner.test.ts`, against the same
    // fixtures. The prompt assertions are the ones worth keeping even
    // though they look like testing a string constant: each of them is a
    // lesson about what the planner does when the sentence is missing.

    fn pool() -> Vec<TargetWord> {
        vec![
            TargetWord {
                lemma: "maleta".into(),
                gloss: "suitcase".into(),
                direction: Direction::Comprehension,
            },
            TargetWord {
                lemma: "facturar".into(),
                gloss: "to check in".into(),
                direction: Direction::Production,
            },
            TargetWord {
                lemma: "berenjena".into(),
                gloss: "aubergine".into(),
                direction: Direction::Comprehension,
            },
        ]
    }

    fn input() -> PlannerInput {
        PlannerInput {
            target_lang_name: "Spanish".into(),
            narration_lang_name: "English".into(),
            pool: pool(),
            request: None,
            previous: None,
        }
    }

    fn prompt_text(input: &PlannerInput, mode: PlanMode) -> String {
        format!("{}\n{}", planner_system(input), planner_user(input, mode))
    }

    fn brief_json() -> serde_json::Value {
        json!({
            "title": "Check-in",
            "setting": "An airline counter at Ezeiza.",
            "goal": "Check the suitcase through to Madrid.",
            "opening": "You reach the counter. The agent looks up.",
            "cast": [{
                "id": "agent",
                "name": "Lucía",
                "role": "check-in agent",
                "voice": "brisk",
                "knows": "the flight is full",
                "wants": "to clear the queue",
            }],
            "beats": [
                { "intent": "She asks for your passport", "pull": ["maleta"] },
                { "intent": "The bag is overweight", "pull": ["facturar"] },
            ],
            "targets": ["maleta", "facturar"],
            "lexicon": [],
        })
    }

    #[test]
    fn puts_the_whole_candidate_pool_in_the_prompt() {
        let text = prompt_text(&input(), PlanMode::New);
        for w in pool() {
            assert!(text.contains(&w.lemma), "{}", w.lemma);
        }
    }

    #[test]
    fn marks_production_direction_words_as_ones_to_elicit() {
        let text = prompt_text(&input(), PlanMode::New);
        assert!(text.contains("- facturar (to check in) [aim to elicit]"));
        assert!(text.contains("- maleta (suitcase)\n"));
        assert!(!text.contains("- maleta (suitcase) [aim to elicit]"));
    }

    #[test]
    fn states_no_quota_a_coherent_scene_beats_a_full_one() {
        assert!(prompt_text(&input(), PlanMode::New).contains("no quota"));
    }

    #[test]
    fn names_the_cast_cap_as_a_ceiling_without_minimising_toward_it() {
        // The cap was never the problem. "Fewer if the situation doesn't
        // need as many. Only include a character the scene genuinely
        // needs" is two sentences of minimising against one number, and it
        // produced a cast of one nearly every time — an airport with a
        // single official in it.
        let text = prompt_text(&input(), PlanMode::New);
        assert!(text.contains(&format!("{SOFT_NPC_CAP} is the ceiling")));
        assert!(text.contains("Two or three characters is normal"));
        assert!(!text
            .to_lowercase()
            .contains("only include a character the scene genuinely needs"));
    }

    #[test]
    fn carries_the_learners_own_request_when_they_gave_one() {
        let mut i = input();
        i.request = Some("something at a pharmacy".into());
        assert!(prompt_text(&i, PlanMode::New)
            .contains("The player asked for: something at a pharmacy"));
        // Whitespace is not a request.
        i.request = Some("   ".into());
        assert!(prompt_text(&i, PlanMode::New)
            .contains("Pick the situation yourself"));
    }

    #[test]
    fn uses_a_brief_sized_budget() {
        assert!(PLANNER_MAX_TOKENS > 1000);
    }

    #[test]
    fn in_continue_mode_carries_the_prior_scene_and_steers_off_used_words() {
        let mut i = input();
        i.previous = Some(PreviousScene {
            brief: parse_scene_brief(&brief_json(), None).unwrap(),
            recent_transcript: "AGENT: ¿Su pasaporte?".into(),
            covered: vec!["maleta".into()],
            keep_goal: false,
        });
        let text = prompt_text(&i, PlanMode::Continue);
        assert!(text.contains("Check-in"));
        assert!(text.contains("¿Su pasaporte?"));
        assert!(text.contains("prefer other words: maleta"));
        assert!(text.contains("keep going rather than end"));
    }

    #[test]
    fn keep_goal_asks_for_the_same_goal_back() {
        let mut i = input();
        i.previous = Some(PreviousScene {
            brief: parse_scene_brief(&brief_json(), None).unwrap(),
            recent_transcript: "x".into(),
            covered: vec![],
            keep_goal: true,
        });
        let text = prompt_text(&i, PlanMode::Continue);
        assert!(text.contains("its goal is UNCHANGED"));
        assert!(text.contains("Send the goal back exactly as it is"));
    }

    #[test]
    fn a_previous_scene_is_ignored_in_new_mode() {
        // The mode decides, not the presence of the field — otherwise
        // "start a fresh scene" after a continuation would quietly extend.
        let mut i = input();
        i.previous = Some(PreviousScene {
            brief: parse_scene_brief(&brief_json(), None).unwrap(),
            recent_transcript: "AGENT: ¿Su pasaporte?".into(),
            covered: vec![],
            keep_goal: false,
        });
        assert!(!prompt_text(&i, PlanMode::New).contains("¿Su pasaporte?"));
    }

    #[test]
    fn accepts_a_well_formed_brief() {
        let out = parse_scene_brief(&brief_json(), None).unwrap();
        assert_eq!(out.title, "Check-in");
        assert_eq!(out.cast[0].id, "agent");
        let mut t = out.targets.clone();
        t.sort();
        assert_eq!(t, ["facturar", "maleta"]);
    }

    #[test]
    fn rejects_a_brief_with_no_cast_goal_or_opening() {
        // Not salvageable the way a stray dialogue line is: everything
        // downstream reads the brief, so a half-parsed one yields a scene
        // with no goal.
        let mut b = brief_json();
        b["cast"] = json!([]);
        assert!(parse_scene_brief(&b, None).is_none());

        let mut b = brief_json();
        b["goal"] = json!("  ");
        assert!(parse_scene_brief(&b, None).is_none());

        let mut b = brief_json();
        b.as_object_mut().unwrap().remove("opening");
        assert!(parse_scene_brief(&b, None).is_none());

        assert!(parse_scene_brief(&json!("not an object"), None).is_none());
    }

    #[test]
    fn slugifies_character_ids_so_one_character_has_one_spelling() {
        let mut b = brief_json();
        b["cast"][0]["id"] = json!("Check-In Agent!");
        let out = parse_scene_brief(&b, None).unwrap();
        assert_eq!(out.cast[0].id, "check-in-agent");
    }

    #[test]
    fn drops_a_target_the_planner_never_planned_a_beat_for() {
        // Naming a word in `targets` without committing a beat to it is
        // not a commitment — and coverage would otherwise report it
        // missing forever.
        let mut b = brief_json();
        b["targets"] = json!(["maleta", "facturar", "berenjena"]);
        let out = parse_scene_brief(&b, None).unwrap();
        let mut t = out.targets.clone();
        t.sort();
        assert_eq!(t, ["facturar", "maleta"]);
    }

    #[test]
    fn drops_a_cast_member_claiming_a_reserved_id() {
        // Observed live (2026-08-30): asked for the cast, gpt-oss-120b
        // listed `player` among them — reading "who is in this scene"
        // rather than "who do you voice". Left in, that persona takes over
        // the learner's own channel, and the orchestrator naming it as a
        // speaker spawns a call that writes the player's lines.
        let mut b = brief_json();
        let agent = b["cast"][0].clone();
        b["cast"] = json!([
            { "id": "player", "name": "You", "role": "traveller" },
            { "id": "narrator", "name": "Narrator" },
            agent,
        ]);
        let out = parse_scene_brief(&b, None).unwrap();
        assert_eq!(
            out.cast.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["agent"]
        );
    }

    #[test]
    fn rejects_a_brief_whose_whole_cast_was_reserved_ids() {
        // Nothing left to voice — better to retry than to run a scene with
        // no one in it.
        let mut b = brief_json();
        b["cast"] = json!([{ "id": "player", "name": "You" }]);
        assert!(parse_scene_brief(&b, None).is_none());
    }

    #[test]
    fn survives_a_cast_member_with_missing_optional_fields() {
        let mut b = brief_json();
        b["cast"] = json!([{ "id": "x", "name": "X" }]);
        let out = parse_scene_brief(&b, None).unwrap();
        assert_eq!(
            out.cast[0],
            PersonaSheet {
                id: "x".into(),
                name: "X".into(),
                role: String::new(),
                voice: String::new(),
                knows: String::new(),
                wants: String::new(),
            }
        );
    }

    #[test]
    fn drops_a_malformed_beat_without_failing_the_brief() {
        let mut b = brief_json();
        b["beats"] = json!([
            { "intent": "She asks for your passport", "pull": ["maleta"] },
            { "intent": "The bag is overweight", "pull": ["facturar"] },
            { "pull": ["x"] },
        ]);
        assert_eq!(parse_scene_brief(&b, None).unwrap().beats.len(), 2);
    }

    #[test]
    fn reads_a_fenced_reply_wrapped_in_prose() {
        let raw = format!(
            "Here's a scene:\n```json\n{}\n```\nHope that works!",
            brief_json()
        );
        assert_eq!(
            parse_planner_reply(&raw, None).unwrap().goal,
            "Check the suitcase through to Madrid."
        );
    }

    #[test]
    fn returns_none_for_a_truncated_brief_so_the_caller_retries() {
        assert!(parse_planner_reply(
            r#"{"title":"Check-in","cast":[{"id":"a""#,
            None
        )
        .is_none());
    }

    // Coverage matches by LEMMA, against what `/v2/gloss` resolves a
    // surface to. A "target" that is not a pool lemma can therefore never
    // be counted by anything — and since a completed scene needs every
    // planned lemma to surface, one of them also denies the scene its only
    // self-reached ending.

    fn with_pull(pull: serde_json::Value) -> serde_json::Value {
        let mut b = brief_json();
        b["beats"] = json!([{ "intent": "i", "pull": pull }]);
        b
    }

    #[test]
    fn resolves_a_word_written_with_its_article() {
        let out =
            parse_scene_brief(&with_pull(json!(["la maleta"])), Some(&pool()))
                .unwrap();
        assert_eq!(out.targets, ["maleta"]);
        assert_eq!(out.beats[0].pull, ["maleta"]);
    }

    #[test]
    fn resolves_a_phrase_down_to_the_pool_word_inside_it() {
        let out = parse_scene_brief(
            &with_pull(json!(["facturar el equipaje"])),
            Some(&pool()),
        )
        .unwrap();
        assert_eq!(out.targets, ["facturar"]);
    }

    #[test]
    fn drops_a_word_the_pool_does_not_hold() {
        // Honest 1/1 over a 1/2 whose second half was unreachable from the
        // start.
        let out = parse_scene_brief(
            &with_pull(json!(["maleta", "inventado"])),
            Some(&pool()),
        )
        .unwrap();
        assert_eq!(out.targets, ["maleta"]);
    }

    #[test]
    fn leaves_the_brief_alone_when_there_is_no_pool_to_check_against() {
        let out =
            parse_scene_brief(&with_pull(json!(["Inventado"])), None).unwrap();
        assert_eq!(out.targets, ["inventado"]);
    }

    #[test]
    fn threads_the_pool_through_the_reply_parser() {
        let out = parse_planner_reply(
            &with_pull(json!(["las maletas", "maleta"])).to_string(),
            Some(&pool()),
        )
        .unwrap();
        assert_eq!(out.targets, ["maleta"]);
    }

    #[test]
    fn asks_the_planner_for_a_lexicon_and_says_what_it_is_for() {
        let text = prompt_text(&input(), PlanMode::New);
        assert!(text.contains("\"lexicon\""));
        assert!(text.contains("register"));
    }

    #[test]
    fn the_lexicon_is_resolved_against_the_pool_like_the_targets_are() {
        let mut b = brief_json();
        b["lexicon"] =
            json!(["la maleta", "berenjena", "inventado", "Facturar"]);
        let out = parse_scene_brief(&b, Some(&pool())).unwrap();
        assert_eq!(out.lexicon, ["maleta", "berenjena", "facturar"]);
    }

    #[test]
    fn the_lexicon_is_empty_not_missing_when_the_planner_left_it_out() {
        assert!(parse_scene_brief(&brief_json(), Some(&pool()))
            .unwrap()
            .lexicon
            .is_empty());
    }

    #[test]
    fn an_empty_pool_resolves_every_word_to_nothing() {
        // Observed: a scene begun before the review session loaded was
        // planned from `[]`, the planner wrote "burst", "pipe", "water",
        // and they went through unchecked because empty was treated as
        // absent. An empty pool is not no pool.
        let mut b = with_pull(json!(["burst", "pipe"]));
        b["lexicon"] = json!(["water"]);
        let out = parse_scene_brief(&b, Some(&[])).unwrap();
        assert!(out.targets.is_empty());
        assert!(out.lexicon.is_empty());
        assert!(out.beats[0].pull.is_empty());
    }

    #[test]
    fn an_empty_pool_tells_the_planner_not_to_invent_words() {
        let mut i = input();
        i.pool = vec![];
        let text = prompt_text(&i, PlanMode::New);
        assert!(text.contains("No words are due"));
        assert!(text.contains("Do not invent words"));
    }

    #[test]
    fn reads_the_planners_present_list_restricted_to_the_cast() {
        let mut b = brief_json();
        b["present"] = json!(["agent", "Ghost"]);
        let out = parse_scene_brief(&b, Some(&pool())).unwrap();
        assert_eq!(out.present, Some(vec!["agent".to_string()]));
    }

    #[test]
    fn present_is_absent_when_the_planner_did_not_say() {
        assert_eq!(
            parse_scene_brief(&brief_json(), Some(&pool()))
                .unwrap()
                .present,
            None
        );
    }

    #[test]
    fn the_goal_budget_is_one_short_sentence() {
        let brief = parse_scene_brief(&brief_json(), None).unwrap();
        assert!(goal_within_budget(&brief, "en"));
        // The real one that prompted the budget: 33 words of
        // qualifications, three rows of chrome above every beat.
        let long = SceneBrief {
            goal: concat!(
                "Get the building manager to understand that you smell gas ",
                "and need an evacuation or emergency technician NOW — not ",
                "tomorrow, not after a form, not after a phone call to ",
                "someone else."
            )
            .into(),
            ..brief
        };
        assert!(!goal_within_budget(&long, "en"));
        assert!(shorter_goal_ask().contains("at most 20 words"));
    }

    #[test]
    fn the_player_is_rewritten_out_of_every_string_the_learner_reads() {
        let mut b = brief_json();
        b["goal"] = json!("The player needs a boarding pass.");
        b["title"] = json!("The player at the counter");
        let out = parse_scene_brief(&b, None).unwrap();
        assert_eq!(out.goal, "You need a boarding pass.");
        assert_eq!(out.title, "You at the counter");
    }
}
