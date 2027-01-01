import "../coast/episode-recall.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  baselineId,
  nextAttempt,
  recallStats,
  type RecallSession,
} from "../lib/episodeRecall";
import type { SidecarLine } from "../lib/types";
import ReadingDialog from "./ReadingDialog";

import { modes } from "../lib/recallEstimates";
import RecallComparison from "./RecallComparison";
function elapsed(ms: number) {
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return minutes + " min";
  if (minutes < 1440) return Math.floor(minutes / 60) + " hr";
  const days = Math.floor(minutes / 1440);
  return days === 1 ? "1 day" : days + " days";
}

export default function EpisodeRecall({
  session,
  lang,
  lines,
  source,
  play,
  stop,
  close,
}: {
  session: RecallSession;
  lang: string;
  lines: SidecarLine[];
  source?: string;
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
  const baseline = baselineId(base);
  const attemptId = next?.id ?? baseline;
  function current() {
    const live = session.read();
    return (nextAttempt(live)?.id ?? baselineId(live[0])) === attemptId;
  }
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
      if (!current()) return close();
      if (!next) return await play(lines[cue]);
      setWaiting(true);
      await play(lines[cue], () => {
        if (request !== playback.current) return;
        setWaiting(false);
        try {
          if (!current()) return close();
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
  return (
    <ReadingDialog page title="Episode recall" onClose={close}>
      <section className="coast-recall">
        <p>
          Sample saved {new Date(base.at).toLocaleDateString()} ·{" "}
          {elapsed(Date.now() - base.at)} ago
        </p>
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
                      [...new Set(times.map(elapsed))].join(", ")
                    : "No answers"}
                </p>
              );
            })}
          </>
        )}
        {!started || !next ? (
          <>
            <RecallComparison
              key={baseline}
              marks={marks}
              session={session}
              lines={lines}
              lang={lang}
              source={source}
              complete={!next}
              replay={(cue) => void replay(cue)}
              stop={stop}
              close={close}
            />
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
        {failed && (
          <p role="alert">
            {next
              ? "Audio unavailable. Retry or skip the line."
              : "Audio unavailable. Replay the line to try again."}
          </p>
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
