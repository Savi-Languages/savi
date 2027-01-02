import { useEffect, useRef, useState } from "react";
import Icon from "../views/Icon";
import ReadingDialog from "../views/ReadingDialog";
import EntryScene from "./EntryScene";
import "./entry.css";
import { lines, readings, words } from "./preview/story";

interface Props {
  back(): void;
  login(): void;
}

// The preview uses only bundled audio and text, even on a shared device.
export default function FreeStory({ back, login }: Props) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [translated, setTranslated] = useState(false);
  const [term, setTerm] = useState("");
  const [error, setError] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const line = lines[index]!;
  const entry = words[term];
  const parts =
    readings[term] ??
    (entry && /\p{Script=Han}/u.test(term) ? [[term, entry[0], entry[1]]] : []);
  useEffect(() => {
    const player = audio.current!;
    return () => player.pause();
  }, []);
  function move(next: number, play = false) {
    const player = audio.current!;
    player.pause();
    setIndex(next);
    setError(false);
    if (next !== index) setTranslated(false);
    player.src = new URL(`./preview/p${next}.mp3`, import.meta.url).href;
    if (play)
      void player.play().catch((err) => {
        if (err.name !== "AbortError") setError(true);
      });
  }
  function replaySentence() {
    if (playing) audio.current?.pause();
    else move(index, true);
  }
  return (
    <section className="free-story">
      <header>
        <button
          className="story-round"
          aria-label="Close preview"
          onClick={back}
        >
          <Icon name="x" size={20} />
        </button>
        <small>Free preview</small>
        <button onClick={login}>Sign in</button>
      </header>
      <div className="sample-art">
        <EntryScene />
      </div>
      <h1 lang="ja">夕暮れの灯台</h1>
      <header>
        <small>
          LINE {index + 1} OF {lines.length}
        </small>
        <button
          aria-pressed={translated}
          onClick={() => setTranslated(!translated)}
        >
          {translated ? "Hide" : "Show"} translation
        </button>
      </header>
      <div className="sample-text">
        <div lang="ja" className="sample-sentence">
          {line.tokens.map((w, i) => {
            const data = words[w];
            return data ? (
              <button
                key={i}
                onClick={() => {
                  audio.current?.pause();
                  setTerm(w);
                }}
              >
                <ruby>
                  {w}
                  {data[0] !== w && <rt>{data[0]}</rt>}
                </ruby>
              </button>
            ) : (
              w
            );
          })}
        </div>
        {translated && <p>{line.en}</p>}
        <p className="preview-hint">
          Tap a word to see its meaning and readings.
        </p>
      </div>
      <audio
        ref={audio}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          if (term) setPlaying(false);
          else if (index + 1 < lines.length) move(index + 1, true);
          else setPlaying(false);
        }}
      />
      {error && <p role="alert">Audio unavailable. Try playing again.</p>}
      <progress
        value={index + 1}
        max={lines.length}
        aria-label="Story progress"
      />
      <footer>
        <button
          className="story-round"
          disabled={!index}
          aria-label="Previous line"
          onClick={() => move(index - 1, playing)}
        >
          <Icon name="skip-back" size={23} />
        </button>
        <button
          className="story-round story-play"
          aria-label={playing ? "Pause" : "Play"}
          onClick={() =>
            playing
              ? audio.current?.pause()
              : audio.current?.src
                ? void audio.current.play().catch(() => setError(true))
                : move(index, true)
          }
        >
          <Icon name={playing ? "pause" : "play"} size={30} />
        </button>
        <button
          className="story-round"
          disabled={index + 1 === lines.length}
          aria-label="Next line"
          onClick={() => move(index + 1, playing)}
        >
          <Icon name="skip-forward" size={23} />
        </button>
      </footer>
      {entry && (
        <ReadingDialog
          title="word study"
          heading="Word study"
          sheet
          onClose={() => {
            audio.current?.pause();
            setTerm("");
          }}
          footer={
            <button className="coast-sheet-done" onClick={login}>
              Sign in to save words
            </button>
          }
        >
          <div className="preview-study">
            <div className="sample-term">
              <h3 lang="ja">
                {term} <small>{entry[0]}</small>
              </h3>
              <button
                className="story-round"
                aria-label={playing ? "Pause sentence" : "Play sentence"}
                onClick={replaySentence}
              >
                <Icon name={playing ? "pause" : "volume"} size={20} />
              </button>
            </div>
            {error && <p role="alert">Sentence audio unavailable.</p>}
            <strong>
              {entry[1]}
              {term === "夕暮れ" && " · twilight"}
            </strong>
            <small className="sample-kind">{entry[2]}</small>
            {parts.length > 0 && (
              <div className="preview-kanji">
                <h3>Kanji and readings</h3>
                <ul>
                  {parts.map(([part, kana, meaning]) => (
                    <li key={part}>
                      <span lang="ja">
                        <ruby>
                          {part}
                          {kana !== part && <rt>{kana}</rt>}
                        </ruby>
                      </span>
                      <div>
                        <strong>{meaning}</strong>
                        <small lang="ja">{kana}</small>
                      </div>
                    </li>
                  ))}
                </ul>
                {term === "夕暮れ" && (
                  <p>暮れ is くれ on its own. After 夕, it becomes ぐれ.</p>
                )}
              </div>
            )}
            <section>
              <p lang="ja">
                {line.tokens.map((w, i) =>
                  w === term ? <mark key={i}>{w}</mark> : w,
                )}
              </p>
              <p>{line.en}</p>
            </section>
            {term === "夕暮れ" && index === 0 && (
              <p>The story begins at the time of day when the light fades.</p>
            )}
          </div>
        </ReadingDialog>
      )}
    </section>
  );
}
