use super::{
    language_rule, rules, scaffold_language_rule, Direction, PlanMode,
    PlannerInput, TargetWord, GOAL_BUDGET, HONEST_CONSEQUENCES_RULE,
    JSON_ONLY_RULE, NEVER_WRITE_PLAYER_RULE, NO_COACHING_RULE,
    SECOND_PERSON_RULE, SOFT_NPC_CAP,
};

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
