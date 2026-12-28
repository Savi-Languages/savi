import type { PlaybackHandoff } from "../lib/playbackHandoff";
import { useEffect, useState, useRef } from "react";
import { api } from "../lib/instances";
import { formatDuration } from "../lib/format";
import { PlaybackElement } from "../lib/playbackElement";
import type { Sidecar, SynthesisReport } from "../lib/types";
import { speak } from "../lib/speech";
import { recapCues } from "../lib/recapPlan";
import Icon from "./Icon";
import ReviewLineMeaning from "./ReviewLineMeaning";

export function ReportGloss({
  word,
  lang,
  inline = false,
}: {
  word: string;
  lang?: string;
  inline?: boolean;
}) {
  const target = useRef<HTMLSpanElement>(null);
  const [meaning, setMeaning] = useState("");
  useEffect(() => {
    setMeaning("");
    const node = target.current;
    if (!lang || !node || typeof IntersectionObserver === "undefined") return;
    let active = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      void api
        .getDict(lang, word)
        .then((res) => {
          if (active) setMeaning(res.entries[0]?.senses[0]?.glosses[0] ?? "");
        })
        .catch(() => {});
    });
    observer.observe(node);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [lang, word]);
  return (
    <span ref={target}>{meaning && (inline ? " · " + meaning : meaning)}</span>
  );
}
export default function RecapReel({
  src,
  words,
  report,
  sidecar,
  close,
  rebuild,
  busy,
  notice,
  handoff,
  playerMinimized,
}: {
  src: string;
  words: string[];
  report: SynthesisReport | null;
  sidecar: Sidecar | null;
  close: () => void;
  rebuild: () => void;
  busy: boolean;
  notice: string | null;
  handoff?: PlaybackHandoff;
  playerMinimized?: boolean;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const active = audio.current;
    if (handoff) handoff.recap = active;
    return () => {
      if (handoff?.recap === active) handoff.recap = null;
    };
  }, [handoff]);
  const [index, select] = useState(0);
  const [playing, play] = useState(false);
  const [failed, fail] = useState(false);
  const cues = recapCues(words, report, sidecar);

  const lang = report?.lang ?? sidecar?.lang;
  const synced = cues.length > 0 && cues.every((c) => c.at != null);
  const cue = synced ? cues[index] : undefined;
  function go(i?: number) {
    const a = audio.current;
    if (!a) return;
    if (i === undefined && !a.paused) {
      a.pause();
      return;
    }
    fail(false);
    if (i !== undefined) {
      const ms = cues[i]?.at;
      if (ms == null) return;
      a.currentTime = ms / 1000;
      select(i);
    }
    void a.play().catch(() => fail(true));
  }
  return (
    <div
      className={
        playerMinimized
          ? "overlay report-page above-player"
          : "overlay report-page"
      }
    >
      <main>
        <button aria-label="Back to study report" onClick={close}>
          <Icon name="back" size={20} />
        </button>
        <h1>Recap reel</h1>
        <p>One recorded line for each word.</p>
        <div className="recap-focus">
          {cue && (
            <>
              <div>
                <strong lang={lang}>{cue.word}</strong> {cue.reading}
                {lang && (
                  <button
                    aria-label="Hear word"
                    onClick={() => {
                      audio.current?.pause();
                      speak(cue.reading || cue.word, lang);
                    }}
                  >
                    <Icon name="volume" size={22} />
                  </button>
                )}
              </div>
              <h3>
                <ReportGloss key={cue.word} word={cue.word} lang={lang} />
              </h3>
              {cue.line && (
                <>
                  <p lang={lang}>{cue.line.text}</p>
                  {lang && (
                    <ReviewLineMeaning
                      key={cue.word}
                      line={cue.line.text}
                      lang={lang}
                    />
                  )}
                </>
              )}
            </>
          )}
          <PlaybackElement
            ref={audio}
            src={src}
            preload="metadata"
            controls={!synced}
            onPlay={() => {
              handoff?.playRecap();
              play(true);
            }}
            onPause={() => play(false)}
            onEnded={() => play(false)}
            onError={() => fail(true)}
            onTimeUpdate={(e) => {
              const now = e.currentTarget.currentTime * 1000;
              let i = 0;
              for (const [n, c] of cues.entries())
                if (c.at != null && c.at <= now) i = n;
              select(i);
            }}
          />
          {cue?.at != null && (
            <div className="recap-controls">
              <button
                aria-label="Previous word"
                disabled={index === 0}
                onClick={() => go(index - 1)}
              >
                <Icon name="skip-back" size={22} />
              </button>
              <button
                aria-label={playing ? "Pause recap" : "Play recap"}
                onClick={() => go()}
              >
                <Icon name={playing ? "pause" : "play"} size={24} />
              </button>
              <button
                aria-label="Next word"
                disabled={cues[index + 1]?.at == null}
                onClick={() => go(index + 1)}
              >
                <Icon name="skip-forward" size={22} />
              </button>
            </div>
          )}
          {failed && <p role="alert">Could not play this recording.</p>}
        </div>
        <div className="report-title">
          <h2>{words.length} tricky words</h2>
          {report && (
            <button disabled={busy} onClick={rebuild}>
              {busy ? "Rebuilding…" : "Rebuild"}{" "}
              <Icon name="refresh" size={16} />
            </button>
          )}
        </div>
        {notice && <p role="status">{notice}</p>}
        {cues.map((c, i) => (
          <button
            className="recap-cue"
            key={c.word + i}
            disabled={!synced}
            aria-current={synced && i === index}
            onClick={() => go(i)}
          >
            {synced && i === index && <Icon name="headphones" size={20} />}
            <span>
              {c.word}
              <small>
                {c.at != null
                  ? formatDuration(c.at).padStart(5, "0")
                  : c.reading}
                <ReportGloss inline word={c.word} lang={lang} />
              </small>
            </span>
            {synced && i === index && <small>Here</small>}
          </button>
        ))}
      </main>
    </div>
  );
}
