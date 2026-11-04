//! Scene types, mirrored from `packages/ui/src/lib/chat/types.ts`.
//!
//! These are WIRE types: the client holds the scene and sends the facts a
//! prompt needs, so every one of these crosses the boundary and carries
//! `camelCase` to match the TS it was mirrored from. Types only, no logic,
//! so every other module in `sim/` can use them without a cycle — the same
//! rule the TS file states for the same reason.
use serde::{Deserialize, Serialize};

/// A character id. `"player"` and `"narrator"` are reserved.
pub type CharacterId = String;

pub const PLAYER: &str = "player";
pub const NARRATOR: &str = "narrator";

/// What fixes a character's identity across stateless spawns.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaSheet {
    pub id: CharacterId,
    pub name: String,
    /// "check-in agent", "border officer" — what they are in the scene.
    pub role: String,
    /// How they speak: clipped, warm, bureaucratic, impatient.
    pub voice: String,
    /// What they know at scene start, in one sentence. Bounds them.
    pub knows: String,
    /// What they want. Gives them a reason to push back.
    pub wants: String,
}

/// One word the scene is being built to exercise.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetWord {
    pub lemma: String,
    pub gloss: String,
    /// Which ranking surfaced it — the planner uses this to decide whether
    /// the NPC should SAY the word or the learner should be pushed to
    /// produce it.
    pub direction: Direction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Comprehension,
    Production,
}

/// A beat the planner committed to, in order.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlannedBeat {
    /// Target lemmas this beat should pull for. May be empty.
    #[serde(default)]
    pub pull: Vec<String>,
    /// What should happen, one short line.
    pub intent: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SceneBrief {
    pub title: String,
    pub setting: String,
    /// What the LEARNER is trying to achieve, concrete enough to resolve.
    pub goal: String,
    pub cast: Vec<PersonaSheet>,
    pub beats: Vec<PlannedBeat>,
    /// The lemmas the beats pull for — the planner's priority within the
    /// lexicon, and nothing more. Not a commitment: the scene owes nobody a
    /// number of words.
    pub targets: Vec<String>,
    /// Due lemmas the planner judged could plausibly come up in THIS
    /// situation: wider than any beat's pull, far narrower than the pool it
    /// chose from. Handed to characters as a vocabulary to prefer, never a
    /// list to work through, and any of them landing counts.
    pub lexicon: Vec<String>,
    /// The opening situation handed to the learner.
    pub opening: String,
    /// Who is with the learner as the scene opens. A cast member the planner
    /// wrote to arrive later is in the cast and not here. Absent means
    /// everyone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub present: Option<Vec<CharacterId>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptLine {
    pub id: String,
    pub speaker: CharacterId,
    /// Target-language speech. Empty for a pure action or narration line.
    #[serde(default)]
    pub say: String,
    /// Stage direction — what was done, or what the narrator reports.
    #[serde(default)]
    pub did: String,
    /// Who this line reached. Absent on lines saved before presence
    /// existed, which read as everyone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heard_by: Option<Vec<CharacterId>>,
    /// Whether `did` happened BEFORE `say` rather than after it. Order is
    /// not decoration: a clerk who checks the schedule and then quotes a
    /// time is doing something different from one who quotes and then
    /// checks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub did_first: Option<bool>,
    pub at_ms: i64,
}

impl TranscriptLine {
    /// Did the learner witness this line? Nearly always — the exception is a
    /// line the orchestrator writes to ONE character about what they did
    /// while away from the learner.
    pub fn heard_by_player(&self) -> bool {
        self.heard_by
            .as_ref()
            .is_none_or(|h| h.iter().any(|c| c == PLAYER))
    }
}

/// The learner's two modes of acting.
///
/// Speech is the language practice and may be spoken or typed; a non-verbal
/// action is *not* target-language production and is typed only. A speech
/// act may carry `did` — something done in the SAME beat, waving while
/// greeting — which is never glossed, counted, or sent through STT.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum LearnerAct {
    #[serde(rename_all = "camelCase")]
    Speech {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        did: Option<String>,
        /// The action came first: the learner typed it in the primary box
        /// and added speech under it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        did_first: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    Action { text: String },
}

impl LearnerAct {
    pub fn text(&self) -> &str {
        match self {
            Self::Speech { text, .. } | Self::Action { text } => text,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Succeeded,
    Failed,
    Abandoned,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_with_no_audience_was_heard_by_everyone() {
        // Lines saved before presence existed carry no `heardBy`, and they
        // must not vanish from the learner's own transcript.
        let mut line = TranscriptLine {
            id: "1".into(),
            speaker: "maria".into(),
            say: "hola".into(),
            did: String::new(),
            heard_by: None,
            did_first: None,
            at_ms: 0,
        };
        assert!(line.heard_by_player());
        line.heard_by = Some(vec!["maria".into(), PLAYER.into()]);
        assert!(line.heard_by_player());
        // The orchestrator's aside to one character, which is nobody
        // else's: not shown, not voiced, not counted as read.
        line.heard_by = Some(vec!["maria".into()]);
        assert!(!line.heard_by_player());
    }

    #[test]
    fn a_learner_act_round_trips_through_the_wire_shape() {
        // The TS union is `{mode: "speech", ...}`, so the tag has to be
        // `mode` and the variants lowercase, or every turn request fails to
        // deserialize with no test having said so.
        let json = r#"{"mode":"speech","text":"hola","didFirst":true}"#;
        let act: LearnerAct = serde_json::from_str(json).unwrap();
        assert_eq!(
            act,
            LearnerAct::Speech {
                text: "hola".into(),
                did: None,
                did_first: Some(true),
            }
        );
        assert_eq!(serde_json::to_string(&act).unwrap(), json);

        let action = r#"{"mode":"action","text":"hands over a passport"}"#;
        let parsed: LearnerAct = serde_json::from_str(action).unwrap();
        assert_eq!(parsed.text(), "hands over a passport");
    }

    #[test]
    fn a_brief_round_trips_in_camel_case() {
        let brief = SceneBrief {
            title: "At the pharmacy".into(),
            present: Some(vec!["maria".into()]),
            ..Default::default()
        };
        let json = serde_json::to_string(&brief).unwrap();
        assert!(json.contains(r#""present":["maria"]"#));
        // Absent rather than null, because the TS reads `present?:` and
        // `undefined` means everyone while `[]` means nobody.
        let empty = SceneBrief::default();
        assert!(!serde_json::to_string(&empty).unwrap().contains("present"));
    }

    #[test]
    fn a_target_word_direction_is_camel_case_on_the_wire() {
        let w: TargetWord = serde_json::from_str(
            r#"{"lemma":"receta","gloss":"prescription",
                "direction":"production"}"#,
        )
        .unwrap();
        assert_eq!(w.direction, Direction::Production);
    }
}
