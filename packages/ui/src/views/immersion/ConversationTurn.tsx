import { useState } from "react";
import LocalReply from "../LocalReply";
import { showsWord, type SpeakingGoal } from "../../lib/spokenPractice";

// Directions are in the interface language. The learner speaks the language
// they are studying. A later attempt keeps the goal but changes the setting.
const scenes = {
  plan: [
    [
      "A friend is free on Saturday. What should you do together?",
      "It might rain. What would you change?",
    ],
    [
      "A visitor has one afternoon in town. What do you suggest?",
      "They have a train to catch. How would you adjust the plan?",
    ],
  ],
  help: [
    [
      "You are at a train station. Ask a staff member for help.",
      "The ticket counter is closed. What else could you ask for?",
    ],
    [
      "You lost something at a café. Ask the server for help.",
      "The server asks where you last saw it. What do you say?",
    ],
  ],
};
const support = {
  plan: ["Suggest one activity.", "Offer a different time or place."],
  help: ["Say what you need.", "Ask one short follow-up question."],
};
const challenge = {
  plan: [
    "Explain why it would suit them.",
    "Give two options and compare them.",
  ],
  help: ["Explain what happened.", "Suggest an alternative and explain why."],
};

export default function ConversationTurn({
  term,
  lang,
  goal,
  later,
  finish,
  skip,
}: {
  term: string;
  lang: string;
  goal: SpeakingGoal;
  later: boolean;
  finish(prompted: boolean): void;
  skip(): void;
}) {
  const [step, turn] = useState(0);
  const [hard, setHard] = useState(false);
  const [shown, show] = useState(!later);
  const lines = scenes[goal][later ? 1 : 0];
  const direction = (hard ? challenge : support)[goal][step];
  const [cued, cue] = useState(false);
  const prompted =
    shown || cued || showsWord(lines[step] + " " + direction, term);
  return (
    <>
      <section className="coast-reply" aria-label="Conversation">
        <small>Turn {step + 1} of 2</small>
        <h2 aria-live="polite">{lines[step]}</h2>
        <p>{direction}</p>
        {shown ? (
          <p>
            Try using <strong lang={lang}>{term}</strong> in your reply.
          </p>
        ) : (
          <button onClick={() => show(true)}>Show word hint</button>
        )}
        <div>
          <button
            onClick={() => {
              if (prompted) cue(true);
              setHard(!hard);
            }}
          >
            {hard ? "More support" : "More challenge"}
          </button>
        </div>
      </section>
      <LocalReply key={step} conversation />
      <button
        className="practice-primary"
        onClick={() => {
          if (step) finish(prompted);
          else {
            if (prompted) cue(true);
            turn(1);
          }
        }}
      >
        I replied aloud
      </button>
      <button className="practice-soft" onClick={skip}>
        Skip this scene
      </button>
    </>
  );
}
