import { useLayoutEffect, useState, useMemo, useRef } from "react";
import ChoiceGroup from "../coast/ChoiceGroup";
import type { AnnotatedToken, SidecarLine } from "../lib/types";
import "../coast/listening-captions.css";

const options = [
  { value: "full", label: "Full" },
  { value: "later", label: "Delayed" },
  { value: "hints", label: "Unfamiliar words" },
  { value: "fade", label: "Progressive" },
] as const;
type Mode = (typeof options)[number]["value"];
type Counters = { reveals: number; exits: number };
export function useCaptionMode(scope: string) {
  const key = "soak.captions.v1." + scope;
  const [state, set] = useState<{ key: string; mode: Mode }>();
  const [counts, count] = useState<{ key: string; data: Counters }>();
  const data = counts?.key === key ? counts.data : { reveals: 0, exits: 0 };
  const mode = useMemo<Mode>(() => {
    if (state?.key === key) return state.mode;
    try {
      const saved = localStorage.getItem(key);
      return options.find((o) => o.value === saved)?.value ?? "full";
    } catch {
      return "full";
    }
  }, [state, key]);
  function choose(mode: Mode) {
    set({ key, mode });
    try {
      localStorage.setItem(key, mode);
    } catch {
      /* Session only. */
    }
  }
  function record(action: keyof Counters) {
    count((old) => {
      const value = old?.key === key ? old.data : { reveals: 0, exits: 0 };
      return { key, data: { ...value, [action]: value[action] + 1 } };
    });
  }
  return { scope, mode, choose, record, data };
}
type Control = ReturnType<typeof useCaptionMode>;

export function CaptionOptions({ control }: { control: Control }) {
  return (
    <div className="coast-hints">
      <strong>Captions in Listen</strong>
      <ChoiceGroup
        label="Listening captions"
        kind="filter"
        options={options}
        value={control.mode}
        onChange={control.choose}
      />
      <small>
        {
          {
            full: "Show the complete line.",
            later: "Reveal each line just past halfway.",
            hints:
              "Hide known words. Keep the full line when evidence is missing.",
            fade: "Start with the full line, then hide known words.",
          }[control.mode]
        }{" "}
        You can reveal the full line at any time.
      </small>
      {control.mode !== "full" && (
        <small>
          This session · {control.data.reveals} manual{" "}
          {control.data.reveals === 1 ? "reveal" : "reveals"} ·{" "}
          {control.data.exits}{" "}
          {control.data.exits === 1 ? "switch" : "switches"} to Read. These
          actions do not grade recall.
        </small>
      )}
    </div>
  );
}

export function caption(
  mode: Mode,
  line: SidecarLine,
  now: number,
  tokens?: AnnotatedToken[],
) {
  const full = line.text;
  const span = line.endMs - line.startMs;
  if (
    mode === "full" ||
    !Number.isFinite(now) ||
    !Number.isFinite(span) ||
    span <= 0 ||
    now >= line.endMs
  )
    return full;
  const progress = Math.max(0, now - line.startMs) / span;
  if (mode === "later") return progress < 0.6 ? "" : full;
  if (!tokens?.length || tokens.map((t) => t.text).join("") !== full)
    return full;
  const words = tokens.filter((t) => t.lemma && t.reportable !== false);
  if (
    !words.length ||
    words.some((t) => !t.bucket && (!t.status || t.status === "no_evidence"))
  )
    return full;
  const known = words.filter(
    (t) => t.bucket === "known" || t.status === "known",
  );
  if (!known.length) return full;
  const hide =
    mode === "fade"
      ? Math.floor(known.length * Math.min(1, progress * 1.25))
      : known.length;
  const masked = new Set(known.slice(0, hide));
  return tokens.map((t) => (masked.has(t) ? "…" : t.text)).join("");
}

export function ListeningCaptions({
  line,
  now,
  tokens,
  lang,
  control,
  translation,
  read,
}: {
  line: SidecarLine;
  now: number;
  tokens?: AnnotatedToken[];
  lang: string;
  control: Control;
  translation?: string;
  read: () => void;
}) {
  const [revealed, show] = useState(false);
  const revealedLine = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    show(false);
  }, [line, control.mode, control.scope]);
  useLayoutEffect(() => {
    if (revealed) revealedLine.current?.focus();
  }, [revealed]);
  const prompt = caption(control.mode, line, now, tokens);
  const full = prompt === line.text || revealed;
  if (control.mode === "full")
    return (
      <button lang={lang} onClick={read}>
        {line.text}
      </button>
    );
  return (
    <div className="coast-hints">
      {full ? (
        <>
          <p lang={lang} ref={revealedLine} tabIndex={-1}>
            {line.text}
          </p>
          {translation && (
            <small lang="en">Machine translation · {translation}</small>
          )}
        </>
      ) : (
        prompt && <p lang={lang}>{prompt}</p>
      )}
      {!full && (
        <button
          onClick={() => {
            show(true);
            control.record("reveals");
          }}
        >
          Reveal line
        </button>
      )}
      <button onClick={read}>Open transcript</button>
    </div>
  );
}
