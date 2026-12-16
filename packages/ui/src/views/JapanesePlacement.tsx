import { useEffect, useRef, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { api } from "../lib/instances";
import {
  estimateLevel,
  lengthLimit,
  nextPrompt,
  placementKey,
  placementSaved,
  readPlacement,
  type Answer,
  type Placement,
} from "../lib/placement";
import LoadingLabel from "./LoadingLabel";

const button = "min-h-11 rounded-xl px-3 py-2 text-sm font-medium";
const secondary = button + " border border-border text-text";
const primary = button + " bg-accent text-bg";

export default function JapanesePlacement({ close }: { close: () => void }) {
  const [check] = useState(() => guardAccount(api));
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [prompt, setPrompt] = useState(() => nextPrompt([]));
  const [chosen, setChosen] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const score = estimateLevel(answers);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.scrollIntoView?.({ block: "center" });
  }, []);
  function advance() {
    if (!prompt || !chosen) return;
    const result: Answer["result"] =
      chosen === "skip"
        ? "skip"
        : chosen === "unknown"
          ? "unknown"
          : chosen === prompt.gloss
            ? "hit"
            : "miss";
    const next = [...answers, { word: prompt.word, result }];
    setAnswers(next);
    setChosen("");
    setPrompt(nextPrompt(next));
  }
  async function save() {
    if (status === "saving") return;
    setStatus("saving");
    try {
      check();
      const at = Date.now();
      const record: Placement = { version: 1, answers, at };
      const row = await api.putSetting(placementKey, record, at);
      check();
      const saved = readPlacement(row.value);
      if (saved?.at !== at) throw Error("Placement changed");
      placementSaved(saved);
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  }
  return (
    <section
      aria-label="Japanese placement"
      ref={section}
      className="space-y-3 pb-3 pt-2"
    >
      {prompt ? (
        <div key={prompt.word} className="space-y-3">
          <div className="flex items-center justify-between text-muted">
            <span>
              Word {answers.length + 1} of {lengthLimit}
            </span>
            <button className={button} onClick={close}>
              Cancel
            </button>
          </div>
          <div
            className="h-1 overflow-hidden rounded-full bg-border"
            role="progressbar"
            aria-valuemax={lengthLimit}
            aria-valuenow={answers.length + 1}
            aria-label="Placement progress"
          >
            <div
              className="h-full rounded-full bg-accent"
              style={{
                width: ((answers.length + 1) / lengthLimit) * 100 + "%",
              }}
            />
          </div>
          <p className="text-center text-muted">Which meaning fits?</p>
          <h3
            aria-live="polite"
            lang="ja"
            className="text-center text-3xl font-semibold"
          >
            {prompt.word}
          </h3>
          <div className="grid grid-cols-2 gap-2">
            {prompt.choices.map((choice) => (
              <button
                key={choice}
                disabled={!!chosen}
                className={
                  chosen && choice === prompt.gloss
                    ? button + " bg-accent-dim text-accent"
                    : secondary
                }
                aria-pressed={chosen === choice}
                onClick={() => setChosen(choice)}
              >
                {choice}
              </button>
            ))}
          </div>
          {chosen ? (
            <div className="space-y-2">
              <p role="status">
                {chosen === prompt.gloss ? "Correct. " : ""}
                <span lang="ja">{prompt.word}</span> means {prompt.gloss}.
              </p>
              <button className={primary + " w-full"} onClick={advance}>
                {answers.length === lengthLimit - 1
                  ? "See result"
                  : "Next word"}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap justify-between">
              <button
                className={secondary}
                onClick={() => setChosen("unknown")}
              >
                I don’t know
              </button>
              <button className={button} onClick={() => setChosen("skip")}>
                Skip
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <h3 className="font-medium">Written recognition</h3>
          <p>
            {answers.filter((a) => a.result === "hit").length} correct of{" "}
            {score.attempts} answered
          </p>
          {score.attempts < 6 ? (
            <p>Answer at least six words for a starting estimate.</p>
          ) : (
            <>
              <p>
                Suggested starting group{" "}
                {Math.min(15, Math.floor(score.mean) + 1)} of 15
              </p>
              <p className="text-muted">
                Saving replaces your placement answers on this account. Your
                known words stay unchanged.
              </p>
              {status === "saved" ? (
                <p role="status">Placement saved.</p>
              ) : (
                <button
                  disabled={status === "saving"}
                  className={primary}
                  onClick={() => void save()}
                >
                  {status === "saving" ? (
                    <LoadingLabel>Saving…</LoadingLabel>
                  ) : (
                    "Use this estimate"
                  )}
                </button>
              )}
              {status === "error" && (
                <p role="alert">
                  Couldn’t save. Check your account and try again.
                </p>
              )}
            </>
          )}
          <button
            disabled={status === "saving"}
            className={secondary}
            onClick={close}
          >
            {status === "saved" ? "Done" : "Close"}
          </button>
        </div>
      )}
    </section>
  );
}
