import { useEffect, useRef, useState } from "react";
import { createPlaybackAudio, disposePlaybackAudio } from "../lib/playbackElement";
import { reviewAudio } from "../lib/watchReview";
import { SidecarCache } from "../lib/encounterLine";
import { resolveTodayOrigin, type TodayOrigin } from "../lib/todayOrigin";
import { resolveAudioUrl } from "../lib/audioSource";
import { todayScope } from "../lib/todayReviewClient";
import type { TodayPrompt } from "../lib/todayReview";
import { readTodayCardDisplay } from "../lib/todayCardDisplay";
import TodayCardDetails from "./TodayCardDetails";
import ReviewSentence from "./ReviewSentence";
import { GRADES } from "../lib/reviewSession";
import Icon from "./Icon";
import JapaneseWordDefinition from "./JapaneseWordDefinition";
import TodaySentenceMeaning from "./TodaySentenceMeaning";
import { TodayAudioCache } from "../lib/todayAudio";
import { playClip, type PlayingClip } from "../lib/clipPlayback";

const buttonBase = "inline-flex items-center justify-center gap-2 min-h-11 rounded-xl border border-border px-4 py-3 text-sm font-medium hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:opacity-50";
export const todayButton = `${buttonBase} bg-surface-2`;
export const todayPrimaryButton = `${buttonBase} bg-accent text-accent-ink`;

/** The same prompt/answer/details shell for both existing schedule owners. */
export default function TodayReviewCard({ prompt, scope, busy, locked, sidecars, clips, onGrade, onRemove }: {
  prompt: TodayPrompt; scope: string; busy: boolean; locked: boolean;
  sidecars: SidecarCache; clips?: TodayAudioCache; onGrade: (rating: number) => void; onRemove: () => void;
}) {
  const listening = prompt.owner === "episode" && prompt.item.learningKind === "listening";
  const production = prompt.owner === "word" && prompt.card.direction === "production";
  const [revealed, setRevealed] = useState(prompt.owner === "word" && !!prompt.continueRevealed);
  const multipleMeanings = prompt.owner === "word" && (prompt.recallSenses?.length ?? 0) > 1;
  const [details, setDetails] = useState(false);
  const [display] = useState(() => readTodayCardDisplay(scope));
  const [allGrades, setAllGrades] = useState(false);
  const [origin, setOrigin] = useState<TodayOrigin | null>(null);
  const [audioState, setAudioState] = useState<"idle" | "loading" | "playing">("idle");
  const [heard, setHeard] = useState(false);
  const [audioError, setAudioError] = useState("");
  const audio = useRef<HTMLAudioElement | null>(null);
  const [ownClips] = useState(() => new TodayAudioCache(scope, () => todayScope() === scope));
  const audioCache = clips ?? ownClips;
  const playingClip = useRef<PlayingClip | null>(null);
  const cancellation = useRef<AbortController | null>(null);
  const loadingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fallback = useRef<Awaited<ReturnType<typeof reviewAudio>>>(null);
  const originTask = useRef<Promise<TodayOrigin> | null>(null);
  const revoke = useRef<(() => void) | undefined>(undefined);
  const generation = useRef(0);
  useEffect(() => {
    let alive = true;
    originTask.current = resolveTodayOrigin(prompt, sidecars);
    void originTask.current
      .then(result => { if (alive && todayScope() === scope) setOrigin(result); })
      .catch(() => { if (alive && todayScope() === scope) setOrigin({ label: "Origin recording unavailable", line: null }); });
    return () => { alive = false; };
  }, [prompt, scope, sidecars]);
  useEffect(() => {
    return () => {
      generation.current++;
      clearTimeout(loadingTimer.current); cancellation.current?.abort(); playingClip.current?.stop();
      disposePlaybackAudio(audio.current); revoke.current?.();
      if (audio.current && !('dispose' in audio.current)) { audio.current.removeAttribute?.("src"); audio.current.load(); }
    };
  }, [prompt, scope]);
  const line = origin?.line;
  useEffect(() => {
    let alive = true;
    if (line && (display.front.audio || display.back.audio || listening))
      void audioCache.prepare(line, () => alive && todayScope() === scope).catch(() => {});
    return () => { alive = false; };
  }, [line, audioCache, scope, display, listening]);
  const sentence = prompt.owner === "episode" ? prompt.item.lineText : line?.text ?? "";
  async function play() {
    if (audioState === "loading" || todayScope() !== scope) return;
    if (audioState === "playing") { audio.current?.pause(); setAudioState("idle"); return; }
    const request = ++generation.current;
    cancellation.current?.abort(); playingClip.current?.stop(); playingClip.current = null;
    disposePlaybackAudio(audio.current);
    if (audio.current && !('dispose' in audio.current)) { audio.current.removeAttribute?.("src"); audio.current.load(); }
    const controller = new AbortController(); cancellation.current = controller;
    const active = () => request === generation.current && todayScope() === scope && !controller.signal.aborted;
    clearTimeout(loadingTimer.current);
    loadingTimer.current = setTimeout(() => {
      if (!active()) return;
      controller.abort(); disposePlaybackAudio(audio.current);
      setAudioState("idle"); setAudioError("Audio took too long to load. Try again.");
    }, 15_000);
    setAudioState("loading"); setAudioError("");
    try {
      const resolved = origin ?? await originTask.current;
      if (!active()) return;
      const resolvedLine = resolved?.line;
      const failed = () => { if (active()) { clearTimeout(loadingTimer.current); setAudioState("idle"); setAudioError("Audio could not play. Try again or finish this session."); } };
      const connect = (player: HTMLAudioElement) => {
        audio.current = player;
        player.addEventListener("playing", () => { if (active()) { clearTimeout(loadingTimer.current); setAudioState("playing"); setHeard(true); } });
        player.addEventListener("pause", () => { if (active()) setAudioState("idle"); });
        player.addEventListener("ended", () => { if (active()) setAudioState("idle"); });
        player.addEventListener("error", failed);
      };
      // Range access and AAC MSE support can differ from whole-file playback
      // (notably Drive CORS without a service worker). Keep the working source
      // fallback if either preparation or decoding fails.
      if (resolvedLine) {
        try {
          const bytes = await audioCache.prepare(resolvedLine, active);
          if (!active()) return;
          if (bytes) {
            const player = createPlaybackAudio(""); connect(player);
            playingClip.current = await playClip(bytes, resolvedLine.startMs, resolvedLine.endMs, player, {
              signal: controller.signal, current: active,
              onStop: () => { if (active()) setAudioState("idle"); },
            });
            return;
          }
        } catch {
          if (!active()) return;
          disposePlaybackAudio(audio.current);
          setAudioState("loading"); setAudioError("");
        }
      }
      // Native engines and fallback recordings retain their source for this
      // card, so a replay never repeats a whole-recording download.
      let clip = fallback.current;
      if (!clip) {
        clip = await (resolvedLine ? resolveAudioUrl(resolvedLine.episode)
          .then(source => ({ ...source, startMs: resolvedLine.startMs, endMs: resolvedLine.endMs }))
          : prompt.owner === "episode" ? reviewAudio(prompt.item, { prepareReview: false }) : Promise.resolve(null));
        if (!active()) { clip?.revoke?.(); return; }
        fallback.current = clip; revoke.current = clip?.revoke;
      }
      if (!active()) return;
      if (!clip) throw Error("missing audio");
      const player = createPlaybackAudio(clip.url, { startMs: clip.startMs, endMs: clip.endMs });
      connect(player);
      player.addEventListener("loadedmetadata", () => {
        if (!active()) return;
        player.currentTime = clip!.startMs / 1000;
        void player.play().catch(failed);
      }, { once: true });
      player.addEventListener("timeupdate", () => { if (player.currentTime >= clip!.endMs / 1000) player.pause(); });
      player.load();
    } catch {
      if (active()) {
        clearTimeout(loadingTimer.current);
        setAudioState("idle"); setAudioError("Original audio is unavailable. Try again or finish this session.");
      }
    }
  }
  const shown = revealed ? display.back : display.front;
  const showAudio = (revealed ? display.back.audio : (!production && (listening || display.front.audio)));
  const grades = allGrades ? GRADES : GRADES.filter(g => g.rating === 1 || g.rating === 3);
  return <article className="today-card space-y-5 border border-border bg-surface p-5 sm:p-8" aria-label="Today review card">
    {(shown.origin || listening || production) && <div className="today-card-meta flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
      {shown.origin && <span className="today-card-origin"><Icon name="captions" size={18} /><span>{prompt.owner === "episode" ? [prompt.item.show, prompt.item.episodeTitle].filter(Boolean).join(" · ") || "Origin not recorded" : origin?.label ?? "Loading origin…"}</span></span>}
      {(listening || production) && <span className="today-card-kind">{listening ? "Listening" : "Production"}</span>}
    </div>}
    {(listening || production || multipleMeanings) && <p className="text-sm text-muted">{listening ? "Listen, then recall the meaning." : production ? "Recall the word." : "Recall as many meanings as you can, then grade each meaning."}</p>}
    {!listening && <p className="today-card-target break-words font-medium" lang={production ? undefined : prompt.lang}>{production ? prompt.answer : prompt.target || sentence}</p>}
    {!revealed && !listening && !production && display.front.sentence && sentence && <section aria-label="Original sentence hint" className="rounded-xl bg-surface-2 p-4">
      <p className="mb-2 text-xs text-muted">Sentence hint</p><p className="whitespace-pre-wrap break-words text-lg" lang={prompt.lang}>{sentence}</p>
    </section>}
    {showAudio && (prompt.owner === "episode" || line) && <button
      className={`${todayButton} today-card-audio`} onClick={() => void play()} disabled={audioState === "loading" || busy || locked}>
      <Icon name={audioState === "playing" ? "pause" : "play"} size={16} />
      {audioState === "loading" ? "Loading audio…" : audioState === "playing" ? "Pause audio" : "Play original audio"}
    </button>}
    {showAudio && prompt.owner === "word" && !line && <p className="text-xs text-muted">{origin ? "Original sentence audio is unavailable for this saved encounter." : "Looking for the original sentence and audio…"}</p>}
    {audioError && <p role="status" className="text-sm text-muted">{audioError}</p>}
    {!revealed ? <button className={`${todayPrimaryButton} today-card-reveal w-full`} disabled={busy || locked || (listening && !heard)}
      onClick={() => setRevealed(true)}>Show answer<Icon name="chevron-right" size={18} /></button> :
      <section aria-label="Answer" className="space-y-4 border-t border-border pt-5">
        {(production || listening) && <p className="break-words text-2xl font-medium" lang={prompt.lang}>{prompt.target}</p>}
        {multipleMeanings && prompt.owner === "word" && <ul className="space-y-2" aria-label="Meanings from this recall">
          {prompt.recallSenses!.map(s => <li key={s.senseKey} className={s.senseKey === prompt.sense.senseKey ? "font-semibold text-accent" : "text-muted"}>{s.gloss}</li>)}
        </ul>}
        {multipleMeanings && <p className="text-sm text-muted">Grade this meaning from your original recall:</p>}
        <p className="text-lg">{prompt.answer || "Explain the meaning in your own words, then check the details if needed."}</p>
        {prompt.owner === "word" && prompt.sense.generated && <p className="text-xs text-muted">Suggested meaning</p>}
        {prompt.lang === "ja" && display.back.japaneseDefinition && prompt.target.trim() && <JapaneseWordDefinition target={prompt.target} scope={scope} />}
        {display.back.sentence && (sentence ? <section aria-label="Original sentence" className="space-y-2">
          <h3 className="text-sm text-muted">Original sentence</h3>
          <div className="rounded-xl bg-surface-2 p-4">{prompt.lang === "ja"
            ? <ReviewSentence key={`${scope}:${sentence}`} text={sentence} lang={prompt.lang} highlight={prompt.target} />
            : <p className="whitespace-pre-wrap break-words text-lg" lang={prompt.lang}>{sentence}</p>}</div>
        </section> : <p className="text-sm text-muted">{origin ? "The original sentence is not available for this saved encounter." : "Loading original sentence…"}</p>)}
        {display.back.sentenceMeaning && <TodaySentenceMeaning key={`${scope}:${prompt.lang}:${sentence}`}
          scope={scope} lang={prompt.lang} sentence={sentence} pending={prompt.owner === "word" && !origin} />}
        <div className={`grid gap-2 ${allGrades ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2"}`}>
          {grades.map(g => <button key={g.rating} className={g.rating === 3 ? todayPrimaryButton : todayButton}
            disabled={busy || locked} onClick={() => onGrade(g.rating)}>{g.label}</button>)}
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={allGrades} onChange={e => setAllGrades(e.target.checked)} />Show Hard and Easy
        </label>
        {prompt.lang === "ja" && prompt.target.trim() && <details onToggle={e => { if (e.currentTarget.open) setDetails(true); }} className="border-t border-border pt-3">
          <summary className="min-h-11 cursor-pointer py-3 text-accent">More details</summary>
          {details && (prompt.owner === "episode" || origin
            ? <TodayCardDetails prompt={prompt} line={sentence} scope={scope} source={origin?.source} display={display.back} />
            : <p role="status">Loading original context…</p>)}
        </details>}
      </section>}
    <div className="today-card-remove border-t border-border pt-4">
      <button className={todayButton} disabled={busy || locked} onClick={onRemove}
        title={`Mark ${listening ? "this listening item" : "this target"} as known. Your past reviews are kept.`}>
        <Icon name="check" size={16} />Remove from review
      </button>
    </div>
  </article>;
}
