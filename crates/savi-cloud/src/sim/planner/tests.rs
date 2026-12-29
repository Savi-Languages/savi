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
    assert!(
        prompt_text(&i, PlanMode::New).contains("Pick the situation yourself")
    );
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
    b["lexicon"] = json!(["la maleta", "berenjena", "inventado", "Facturar"]);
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
