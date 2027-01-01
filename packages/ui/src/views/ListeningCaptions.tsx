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
const delays = [
  { value: "line", label: "By line" },
  { value: "500", label: "0.5 s" },
  { value: "1000", label: "1 s" },
  { value: "2000", label: "2 s" },
] as const;
type Mode = (typeof options)[number]["value"];
type Delay = (typeof delays)[number]["value"];
type Counters = { reveals: number; exits: number };
const empty: Counters = { reveals: 0, exits: 0 };

function useCaptionChoice<T extends string>(
  key: string,
  choices: readonly { value: T }[],
  fallback: NoInfer<T>,
) {
  const [state, set] = useState<{ key: string; value: T }>();
  const value = useMemo(() => {
    if (state?.key === key) return state.value;
    try {
      const saved = localStorage.getItem(key);
      return choices.find((o) => o.value === saved)?.value ?? fallback;
    } catch {
      return fallback;
    }
  }, [state, key, choices, fallback]);
  function choose(next: T) {
    set({ key, value: next });
    try {
      localStorage.setItem(key, next);
    } catch {
      /* Session only. */
    }
  }
  return [value, choose] as const;
}

export function useCaptionMode(scope: string) {
  const key = "soak.captions.v1." + scope;
  const [mode, choose] = useCaptionChoice(key, options, "full");
  const [delay, chooseDelay] = useCaptionChoice(
    "soak.captionDelay.v1." + scope,
    delays,
    "line",
  );
  const [counts, count] = useState<{
    key: string;
    byMode: Partial<Record<Mode, Counters>>;
  }>();
  const data = counts?.key === key ? (counts.byMode[mode] ?? empty) : empty;
  function record(action: keyof Counters) {
    count((old) => {
      const byMode = old?.key === key ? old.byMode : {};
      const value = byMode[mode] ?? empty;
      const next = { ...value, [action]: value[action] + 1 };
      return { key, byMode: { ...byMode, [mode]: next } };
    });
  }
  return { scope, mode, choose, delay, chooseDelay, record, data };
}
type Control = ReturnType<typeof useCaptionMode>;

export function CaptionOptions({ control }: { control: Control }) {
  const { reveals, exits } = control.data;
  const label = options.find((o) => o.value === control.mode)?.label;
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
      {control.mode === "later" && (
        <>
          <strong>Reveal after</strong>
          <ChoiceGroup
            label="Caption delay"
            kind="filter"
            options={delays}
            value={control.delay}
            onChange={control.chooseDelay}
          />
        </>
      )}
      <small>
        {
          {
            full: "Show the complete line.",
            later:
              control.delay === "line"
                ? "Reveal each line just past halfway."
                : "Short lines appear sooner to leave time to read.",
            hints:
              "Hide known words. Keep the full line when evidence is missing.",
            fade: "Start with the full line, then hide known words.",
          }[control.mode]
        }{" "}
        You can reveal the full line at any time.
      </small>
      {(control.mode !== "full" || exits > 0) && (
        <small>
          {label} this session ·{" "}
          {control.mode !== "full" && (
            <>
              {reveals} manual {reveals === 1 ? "reveal" : "reveals"} ·{" "}
            </>
          )}
          {exits} {exits === 1 ? "switch" : "switches"} to Read. These actions
          do not grade recall.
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
  delay: Delay = "line",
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
  const elapsed = Math.max(0, now - line.startMs);
  const progress = elapsed / span;
  if (mode === "later") {
    if (delay === "line") return progress < 0.6 ? "" : full;
    // Leave half a second to read, or 40% of a short cue. Media time
    // naturally follows pauses, replays, seeking and speed changes.
    const latest = Math.max(span * 0.6, span - 500);
    return elapsed < Math.min(Number(delay), latest) ? "" : full;
  }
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
  replay,
}: {
  line: SidecarLine;
  now: number;
  tokens?: AnnotatedToken[];
  lang: string;
  control: Control;
  translation?: string;
  read: () => void;
  replay?: () => void;
}) {
  const [revealed, show] = useState(false);
  const revealedLine = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    show(false);
  }, [line, control.mode, control.scope]);
  useLayoutEffect(() => {
    if (revealed) revealedLine.current?.focus();
  }, [revealed]);
  const prompt = caption(control.mode, line, now, tokens, control.delay);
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
      <div className="coast-caption-actions">
        <button onClick={read}>Open transcript</button>
        {replay && (
          <button
            type="button"
            onClick={() => {
              // Rewinding hides even an automatically revealed line. Keep
              // this cue visible until a seek, track or cue change.
              if (!full) control.record("reveals");
              show(true);
              replay();
            }}
          >
            Replay with full text
          </button>
        )}
      </div>
    </div>
  );
}
