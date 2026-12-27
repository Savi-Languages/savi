import { sceneArt } from "./SceneSetup";
import LoadingLabel from "../LoadingLabel";
// After the scene: what happened, and what to do about it.
//
// The word lists here are COUNTED, not generated — coverage already knows,
// lemmatized, from the gloss the scene ran anyway. Only the prose is the
// model's, and only for the part a count cannot express.
//
// Ending is never final: "keep going" runs a fresh planning pass over the same
// scene, because a learner who is enjoying it should not have to start over to
// carry on.

import { useEffect, useState } from "react";
import { fault, toSaviError } from "../../lib/saviError";
import type { SaviError } from "../../lib/saviError";
import { api } from "../../lib/instances";
import { cloudLlm } from "../../lib/chat/llm";
import {
  buildDebriefPrompt,
  parseDebrief,
  wordReport,
} from "../../lib/chat/prompt/debrief";
import type { Debrief } from "../../lib/chat/prompt/debrief";
import type { Ending } from "../../lib/chat/scene";
import type { SceneState } from "../../lib/chat/types";
import FaultNotice from "../FaultNotice";
import ReviewLoadingIndicator from "../ReviewLoadingIndicator";

interface Props {
  scene: SceneState;
  ending: Ending;
  targetLangName: string;
  narrationLangName: string;
  /** The scene's own model choice — the debrief is a scene call too. */
  model?: Record<string, string>;
  busy: boolean;
  onKeepGoing(): void;
  onNewScene(): void;
}

export default function SceneDebrief({
  scene,
  ending,
  targetLangName,
  narrationLangName,
  model,
  busy,
  onKeepGoing,
  onNewScene,
}: Props) {
  const [debrief, setDebrief] = useState<Debrief | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [loading, setLoading] = useState(true);
  /** Bumped by Retry. The usual reason a debrief fails is every provider
   *  being rate-limited or out of credit for a moment, which a retry a few
   *  seconds later often gets past. */
  const [attempt, setAttempt] = useState(0);
  const report = wordReport(scene.coverage);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setDebrief(null);
    cloudLlm(api, model)
      .complete(
        buildDebriefPrompt({
          brief: scene.brief,
          coverage: scene.coverage,
          transcript: scene.transcript,
          outcome: ending.outcome,
          targetLangName,
          narrationLangName,
        }),
      )
      .then((reply) => {
        if (!alive) return;
        const parsed = parseDebrief(reply.text);
        if (parsed) {
          setDebrief(parsed);
          return;
        }
        // A reply that came back but could not be used — not JSON, cut off,
        // or neither a summary nor a note. This used to be `null` and
        // nothing else: the waiting line vanished and the screen simply had
        // less on it, with no way to tell a failure from a scene with
        // nothing to say.
        setError(
          fault({
            component: "ui.sceneDebrief",
            code: "debrief_failed",
            cause: fault({
              component: "chat.debrief",
              // Truncation rides in `facts`: `brief_truncated` names the
              // PLANNER's token ceiling, which is not this call's.
              code: "ai_reply_unusable",
              detail: `${reply.provider}/${reply.model}:\n${reply.text}`,
              facts: {
                truncated: reply.truncated,
                replyChars: reply.text.length,
              },
            }),
          }),
        );
      })
      .catch(
        (e) =>
          alive &&
          setError(
            toSaviError(e, {
              component: "ui.sceneDebrief",
              code: "debrief_failed",
            }),
          ),
      )
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [
    scene,
    ending.outcome,
    targetLangName,
    narrationLangName,
    model,
    attempt,
  ]);

  return (
    <div className="scene-report">
      <h1>Looking back</h1>
      <div
        className={
          "practice-art scene-" +
          sceneArt(scene.brief.title + " " + scene.brief.goal)
        }
      />
      <div>
        <h2 className="text-lg font-medium text-text">
          {ending.outcome === "succeeded"
            ? "You got there"
            : ending.outcome === "failed"
              ? "That did not go your way"
              : "You called it there"}
        </h2>
        <p className="mt-1 text-sm text-muted">
          {scene.brief.goal} · {scene.turn}{" "}
          {scene.turn === 1 ? "turn" : "turns"}
        </p>
      </div>

      <div className="scene-actions">
        <button
          type="button"
          onClick={onKeepGoing}
          disabled={busy}
          className={
            "min-h-11 rounded-[10px] border border-border px-4 text-[15px] " +
            "text-text transition-colors hover:border-accent " +
            "hover:text-accent disabled:opacity-50"
          }
        >
          {busy ? <LoadingLabel>Working…</LoadingLabel> : "Keep going"}
        </button>
        <button
          type="button"
          onClick={onNewScene}
          disabled={busy}
          className={
            "min-h-11 rounded-[10px] bg-accent px-4 text-[15px] font-medium " +
            "text-accent-ink transition-opacity hover:opacity-90 " +
            "disabled:opacity-50"
          }
        >
          New scene
        </button>
      </div>
      <section>
        <WordRow
          label="You used"
          hint="said them yourself"
          words={report.produced}
          tone="text-success"
        />
        <WordRow
          label="You met"
          hint="heard or read them"
          words={report.met}
          tone="text-accent"
        />
      </section>

      {loading && <ReviewLoadingIndicator label="Looking back…" />}
      {error !== null && (
        <div className="flex flex-col items-start gap-2">
          <FaultNotice fault={error} />
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className={
              "min-h-11 rounded-[10px] border border-border px-3 text-sm " +
              "text-text transition-colors hover:border-accent " +
              "hover:text-accent"
            }
          >
            Retry
          </button>
        </div>
      )}

      {debrief && (
        <section
          className={
            "flex flex-col gap-3 rounded-card border border-border " +
            "bg-surface " +
            "p-4"
          }
        >
          {debrief.summary !== "" && (
            <p className="text-[15px] text-text">{debrief.summary}</p>
          )}
          {debrief.notes.map((note, i) => (
            <div
              key={i}
              className={
                "flex flex-col gap-0.5 border-l-2 border-border pl-3 text-sm"
              }
            >
              <span className="text-muted line-through">{note.said}</span>
              <span className="text-text">{note.better}</span>
              {note.why !== "" && (
                <span className="text-xs text-muted">{note.why}</span>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function WordRow({
  label,
  hint,
  words,
  tone,
}: {
  label: string;
  hint: string;
  words: string[];
  tone: string;
}) {
  if (words.length === 0) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
      <span className={`font-medium ${tone}`}>{label}</span>
      <span className="text-xs text-muted">({hint})</span>
      <ul className="w-full">
        {words.map((word) => (
          <li key={word}>{word}</li>
        ))}
      </ul>
    </div>
  );
}
