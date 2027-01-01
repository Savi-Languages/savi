import { lazy, Suspense, useState } from "react";
import { evidenceReader, learnerKey } from "../lib/localEvidence";
import {
  measureLine,
  modes,
  recognition,
  type Mode,
} from "../lib/recallEstimates";
import type { RecallSession, Snapshot } from "../lib/episodeRecall";
import type { SidecarLine } from "../lib/types";
import { formatDuration } from "../lib/format";

const RecallExamples = lazy(() => import("./RecallExamples"));

type Pair = [number, number];
function difference(pairs: Pair[]) {
  const mean = (i: number) =>
    Math.round(pairs.reduce((n, p) => n + p[i], 0) / pairs.length / 100);
  const a = mean(0);
  const b = mean(1);
  const delta = b - a;
  const points = delta > 0 ? "+" + delta : delta;
  return (
    a +
    "% → " +
    b +
    "% (" +
    (delta === 0
      ? "unchanged"
      : points + (Math.abs(delta) === 1 ? " point" : " points")) +
    ")"
  );
}

type Props = {
  marks: Snapshot["marks"];
  session: RecallSession;
  lang: string;
  lines: SidecarLine[];
  complete: boolean;
  replay(cue: number): void;
  close(): void;
  stop(): void;
  source?: string;
};

export default function RecallComparison({
  marks,
  session,
  lang,
  lines,
  complete,
  replay,
  close,
  stop,
  source,
}: Props) {
  const [visible, reveal] = useState<number>();
  const [expanded, expand] = useState<number>();
  if (session.owner !== learnerKey()) return null;
  const base = marks[0];
  const before = session.originalWords(base);
  const now = Date.now();
  const evidence = evidenceReader();
  const rows = base.samples.map((sample, i) => {
    const line = lines[sample.cue];
    const current = measureLine(line.text, now, lang, evidence);
    const comparable = before !== "changed" && now >= base.at;
    function pair(mode: Mode): Pair[] {
      const a = sample[mode];
      const b = current[mode];
      return comparable && a !== null && b !== null ? [[a, b]] : [];
    }
    const missed = marks
      .slice(2 * i + 1, 2 * i + 3)
      .some((m) => m.result === false);
    const gains = modes.map((mode) =>
      comparable && Array.isArray(before)
        ? recognition(current, before[i], base.at, mode)
        : [],
    );
    return { sample, line, current, pair, missed, gains };
  });
  return (
    <>
      <h3>Word estimates</h3>
      <p>Estimated familiarity on lines with evidence for the same words.</p>
      {modes.map((mode) => {
        const pairs = rows.flatMap((row) => row.pair(mode));
        const missing = rows.every((row) => row.sample[mode] === null);
        return (
          <p key={mode}>
            {mode} ·{" "}
            {pairs.length
              ? difference(pairs) +
                " · " +
                pairs.length +
                (pairs.length === 1 ? " line" : " lines")
              : missing
                ? "First estimate unavailable"
                : "No comparable estimate"}
          </p>
        );
      })}
      {complete && (
        <>
          <h3>Sampled lines</h3>
          <p>Replay without captions. Your answers stay the same.</p>
          <p>
            This small sample may miss changes elsewhere. It can’t show which
            episode or practice caused a change.
          </p>
          {rows.map(({ sample, line, pair, current, missed, gains }, i) => (
            <article key={sample.cue}>
              <button
                className="coast-sheet-row"
                onClick={() => {
                  reveal(undefined);
                  expand(undefined);
                  replay(sample.cue);
                }}
              >
                <span>
                  Replay line {i + 1} · {formatDuration(line.startMs)}
                  {missed && " · Needs practice"}
                </span>
              </button>
              {modes.map((mode, j) => {
                const values = pair(mode);
                const gained = visible === i && gains[j].length > 0;
                if (!values.length && !gained) return null;
                return (
                  <div key={mode}>
                    <p>
                      {mode} ·{" "}
                      {values.length
                        ? difference(values)
                        : "No comparable line estimate"}
                    </p>
                    {gained && (
                      <p>
                        New recognition estimate ·{" "}
                        <mark lang={lang}>{gains[j].join(" · ")}</mark>
                      </p>
                    )}
                  </div>
                );
              })}
              <button
                className="coast-sheet-row"
                aria-expanded={visible === i}
                onClick={() => {
                  expand(undefined);
                  reveal(visible === i ? undefined : i);
                }}
              >
                {visible === i ? "Hide" : "Show"} text for line {i + 1}
              </button>
              {visible === i && (
                <>
                  <p lang={lang}>{line.text}</p>
                  {source && <small>{source}</small>}
                  {gains.some((g) => g.length) && (
                    <small>
                      Highlighted words moved from below 50% to above 50%
                      estimated recognition after review on this device.
                    </small>
                  )}
                </>
              )}
              {visible === i && !!current.terms.length && (
                <button
                  className="coast-sheet-row"
                  aria-expanded={expanded === i}
                  onClick={() => {
                    stop();
                    expand(expanded === i ? undefined : i);
                  }}
                >
                  {expanded === i ? "Hide" : "Find"} practice examples
                </button>
              )}
              {visible === i && expanded === i && (
                <Suspense fallback={<p role="status">Opening examples…</p>}>
                  <RecallExamples
                    owner={session.owner}
                    terms={current.terms.map((term) => term.word)}
                    lang={lang}
                    close={close}
                  />
                </Suspense>
              )}
            </article>
          ))}
        </>
      )}
    </>
  );
}
