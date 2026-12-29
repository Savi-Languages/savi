use super::{
    as_array, as_text, as_texts, parse_llm_json, to_second_person, BTreeSet,
    OnceLock, PersonaSheet, PlannedBeat, Regex, SceneBrief, Shape, TargetWord,
    NARRATOR, PLAYER,
};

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
