import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import "../coast/recording-preview.css";

export interface Excerpt {
  row: number;
  start: number;
  end?: number;
}
export interface PreviewHandle {
  passage: (excerpt: Excerpt) => void;
}

export const RecordingPreview = forwardRef<
  PreviewHandle,
  {
    file: File;
    onRow?: (row: number | null) => void;
  }
>(function RecordingPreview({ file, onRow }, ref) {
  const audio = useRef<HTMLAudioElement>(null);
  const [clip, setClip] = useState<Excerpt | null>(null);
  const request = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [problem, setProblem] = useState("");
  const [position, setPosition] = useState(0);
  const [length, setLength] = useState(0);

  useEffect(() => {
    const el = audio.current!;
    setPosition(0);
    setLength(0);
    setPlaying(false);
    setProblem("");
    setClip(null);
    onRow?.(null);
    if (!URL.createObjectURL) return;
    const url = URL.createObjectURL(file);
    el.src = url;
    return () => {
      request.current++;
      el.pause();
      el.removeAttribute("src");
      el.load();
      URL.revokeObjectURL(url);
    };
  }, [file, onRow]);

  function pause() {
    request.current++;
    audio.current?.pause();
    setPlaying(false);
    onRow?.(null);
  }
  function seek(seconds: number) {
    const element = audio.current;
    if (!element) return;
    element.currentTime = seconds;
    setPosition(seconds);
  }
  function stop() {
    pause();
    seek(clip ? clip.start / 1000 : 0);
  }
  function missing() {
    pause();
    setClip(null);
    seek(0);
    setProblem("That part is missing. Try an earlier passage.");
  }
  function update() {
    const element = audio.current;
    if (!element) return;
    const end = clip?.end;
    if (end !== undefined && element.currentTime * 1000 >= end) {
      stop();
      return;
    }
    setPosition(element.currentTime);
  }

  function play(which: Excerpt | null) {
    const element = audio.current;
    if (!element) return;
    const start = (which?.start ?? 0) / 1000;
    const end = which?.end === undefined ? Infinity : which.end / 1000;
    if (
      !Number.isFinite(start) ||
      start < 0 ||
      (which?.end !== undefined && !Number.isFinite(end)) ||
      end <= start ||
      (length && start >= length)
    ) {
      missing();
      return;
    }
    const same =
      clip?.row === which?.row &&
      clip?.start === which?.start &&
      clip?.end === which?.end;
    if (same && playing) {
      pause();
      return;
    }
    if (!same) pause();
    setClip(which);
    setProblem("");
    if (!same || element.currentTime < start || element.currentTime >= end)
      seek(start);
    const id = ++request.current;
    setPlaying(true);
    onRow?.(which?.row ?? null);
    void element.play().catch(() => {
      if (id !== request.current) return;
      pause();
      setProblem("Playback blocked. Press play to retry or reopen the file.");
    });
  }

  useImperativeHandle(ref, () => ({ passage: play }));
  useEffect(() => {
    // Switching straight from the full recording can keep playing true.
    const end = clip?.end;
    if (!playing || end === undefined) return;
    const timer = setInterval(() => {
      const el = audio.current;
      if (el && el.currentTime * 1000 >= end) stop();
    }, 30);
    return () => clearInterval(timer);
  }, [playing, clip]);
  const start = (clip?.start ?? 0) / 1000;
  const end = Math.min((clip?.end ?? Infinity) / 1000, length);
  const show = (s: number) => s.toFixed(1) + "s";
  return (
    <section className="coast-recording-preview" aria-label="Local preview">
      <audio
        ref={audio}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const duration = e.currentTarget.duration;
          if (!Number.isFinite(duration)) return;
          setLength(duration);
          if (clip && start >= duration) missing();
        }}
        onTimeUpdate={update}
        onEnded={stop}
        onPause={(e) => {
          if (e.currentTarget.paused) {
            setPlaying(false);
            onRow?.(null);
          }
        }}
        onError={() => {
          pause();
          setProblem(
            "Audio unavailable. Reopen the recording or try another file.",
          );
        }}
      />
      <span>
        {clip ? "Passage " + clip.row : "Recording"}
        {length > 0 && " · " + show(start) + " – " + show(end)}
      </span>
      <input
        type="range"
        aria-label="Seek preview"
        aria-valuetext={show(position)}
        min={start}
        max={Math.max(start, end)}
        step="0.01"
        value={position}
        disabled={end <= start}
        onChange={(e) => seek(e.target.valueAsNumber)}
      />
      <button type="button" onClick={() => play(clip)}>
        {playing ? "Pause preview" : "Play preview"}
      </button>
      <button type="button" onClick={stop}>
        Stop preview
      </button>
      {clip && (
        <button type="button" onClick={() => play(null)}>
          Full recording
        </button>
      )}
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
});
