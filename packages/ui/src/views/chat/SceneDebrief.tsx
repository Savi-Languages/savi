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
import { toSaviError } from "../../lib/saviError";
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
  const report = wordReport(scene.coverage);

  useEffect(() => {
    let alive = true;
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
      .then((reply) => alive && setDebrief(parseDebrief(reply.text)))
      .catch(
        (e) =>
          alive &&
          setError(
            toSaviError(e, {
              component: "ui.sceneDebrief",
              code: "save_failed",
            }),
          ),
      )
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [scene, ending.outcome, targetLangName, narrationLangName, model]);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-lg font-medium text-text">
          {ending.outcome === "succeeded"
            ? "You got there"
            : ending.outcome === "failed"
              ? "That did not go your way"
              : "You called it there"}
        </h2>
        <p className="mt-1 text-sm text-muted">{scene.brief.goal}</p>
      </div>

      {/* Counted, not generated. */}
      <section
        className={
          "flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
        }
      >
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

      {loading && <p className="text-sm text-muted">Looking back over it…</p>}
      {error !== null && <FaultNotice fault={error} />}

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

      <div className="flex flex-wrap gap-2">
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
          {busy ? "Working…" : "Keep going"}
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
      <span className="text-text">{words.join(", ")}</span>
    </div>
  );
}
