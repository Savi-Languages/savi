import "../coast/episode-recall.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  estimateCue,
  nextAttempt,
  recallStats,
  type RecallSession,
  type Mode,
} from "../lib/episodeRecall";
import type { SidecarLine } from "../lib/types";
import ReadingDialog from "./ReadingDialog";

const modes = ["listening", "reading"] as const;
function elapsed(ms: number) {
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return minutes + " min";
  if (minutes < 1440) return Math.floor(minutes / 60) + " hr";
  return Math.floor(minutes / 1440) + " days";
}

export default function EpisodeRecall({
  session,
  lang,
  lines,
  play,
  stop,
  close,
}: {
  session: RecallSession;
  lang: string;
  lines: SidecarLine[];
  play: (cue: SidecarLine, onProgress?: () => void) => Promise<void>;
  stop: () => void;
  close: () => void;
}) {
  const [marks, update] = useState(() => session.read());
  const [status, show] = useState("Saved on device");
  const [heard, setHeard] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const playback = useRef(0);
  const [failed, fail] = useState(false);
  const [started, start] = useState(marks.length > 1);
  const [retry, reload] = useState(0);
  const base = marks[0];
  const next = nextAttempt(marks);
  const attemptId = next?.id;
  useLayoutEffect(() => {
    setHeard(undefined);
    setWaiting(false);
    fail(false);
    return () => {
      playback.current++;
      stop();
    };
  }, [session, attemptId, stop]);
  useEffect(() => {
    let stale = false;
    session
      .sync()
      .then((r) => {
        if (stale) return;
        update(r.marks);
        show(r.synced ? "Synced" : "Saved on device · Sync pending");
      })
      .catch(() => {
        if (!stale) close();
      });
    return () => {
      stale = true;
    };
  }, [session, marks.length, retry]);
  async function replay(cue: number) {
    const request = ++playback.current;
    fail(false);
    setHeard(undefined);
    try {
      if (nextAttempt(session.read())?.id !== attemptId) return close();
      if (!next) return await play(lines[cue]);
      setWaiting(true);
      await play(lines[cue], () => {
        if (request !== playback.current) return;
        setWaiting(false);
        try {
          if (nextAttempt(session.read())?.id !== attemptId) return close();
          setHeard(attemptId);
        } catch {
          close();
        }
      });
    } catch {
      if (request === playback.current) {
        playback.current++;
        setWaiting(false);
        setHeard(undefined);
        fail(true);
      }
    }
  }
  function grade(value: boolean | null) {
    if (!next) return;
    if (value !== null && next.mode === "listening" && heard !== next.id)
      return;
    try {
      update(session.append(next.id, value));
      show("Saved on device");
    } catch {
      close();
    }
  }
  function comparison(mode: Mode) {
    const pairs = base.samples.flatMap((s) => {
      const a = s[mode];
      if (a === null) return [];
      const b = estimateCue(lines[s.cue].text, mode, Date.now(), lang);
      return b === null ? [] : [[a, b]];
    });
    if (!pairs.length) return "Estimate unavailable";
    const mean = (i: number) =>
      Math.round(pairs.reduce((n, p) => n + p[i], 0) / pairs.length / 100);
    const delta = mean(1) - mean(0);
    return (
      mean(0) +
      "% → " +
      mean(1) +
      "% (" +
      (delta > 0 ? "+" : "") +
      delta +
      " points, " +
      pairs.length +
      " lines)"
    );
  }
  return (
    <ReadingDialog page title="Episode recall" onClose={close}>
      <section className="coast-recall">
        <p>
          First opened {elapsed(Date.now() - base.at)} ago ·{" "}
          {base.samples.length} sampled lines
        </p>
        {!started || !next ? (
          <>
            <h3>Word estimates</h3>
            <p>
              Based on earlier word practice where the same words have evidence.
              These percentages estimate familiarity.
            </p>
            {modes.map((mode) => (
              <p key={mode}>
                {mode} · {comparison(mode)}
              </p>
            ))}
            {!started && (
              <>
                <p>
                  Come back after a day to check delayed recall, or try now.
                  Your first answer for each line is final. Skips are excluded.
                </p>
                <button className="coast-sheet-row" onClick={() => start(true)}>
                  Start recall check
                </button>
              </>
            )}
          </>
        ) : null}
        {started && next && (
          <>
            <h3>
              Line {Math.ceil(next.slot / 2)} · {next.mode}
            </h3>
            {next.mode === "listening" ? (
              <button
                className="coast-sheet-row"
                onClick={() => void replay(next.cue)}
              >
                Play original audio
              </button>
            ) : (
              <p lang={lang}>{lines[next.cue].text}</p>
            )}
            {waiting && (
              <p aria-live="polite">
                Waiting for audio. If it stalls, replay or skip this line.
              </p>
            )}
            <p>Did you understand the line?</p>
            {([true, false, null] as const).map((v, i) => (
              <button
                key={i}
                className="coast-sheet-row"
                disabled={
                  v !== null && next.mode === "listening" && heard !== next.id
                }
                onClick={() => grade(v)}
              >
                {["Yes", "Not yet", "Skip"][i]}
              </button>
            ))}
          </>
        )}
        {started && !next && (
          <>
            <h3>Self-reported understanding</h3>
            {modes.map((mode) => {
              const { hits, n, elapsed: times } = recallStats(marks, mode);
              return (
                <p key={mode}>
                  {mode} ·{" "}
                  {n
                    ? hits +
                      " of " +
                      n +
                      " after " +
                      times.map(elapsed).join(", ")
                    : "No answers"}
                </p>
              );
            })}
            {base.samples.map((s, i) =>
              marks
                .slice(2 * i + 1, 2 * i + 3)
                .some((m) => m.result === false) ? (
                <button
                  key={s.cue}
                  className="coast-sheet-row"
                  onClick={() => void replay(s.cue)}
                >
                  Replay line {i + 1} · {lines[s.cue].text}
                </button>
              ) : null,
            )}
          </>
        )}
        {failed && (
          <p role="alert">Audio unavailable. Retry or skip the line.</p>
        )}
        <small role="status">{status}</small>
        {status.includes("pending") && (
          <button className="coast-sheet-row" onClick={() => reload(retry + 1)}>
            Retry sync
          </button>
        )}
      </section>
    </ReadingDialog>
  );
}
