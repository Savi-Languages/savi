import { useEffect, useRef, useState } from "react";
import { createPlaybackAudio, disposePlaybackAudio } from "../lib/playbackElement";
import { reviewAudio } from "../lib/watchReview";
import { SidecarCache } from "../lib/encounterLine";
import { resolveTodayOrigin, type TodayOrigin } from "../lib/todayOrigin";
import { resolveAudioUrl } from "../lib/audioSource";
import { loadTodayDetails, todayScope } from "../lib/todayReviewClient";
import type { TodayPrompt } from "../lib/todayReview";
import { cardSections, splitCardSections, type RichReviewCard } from "../lib/reviewCard";
import { safeCardNode } from "./ReviewCardDetails";
import { GRADES } from "../lib/reviewSession";
import Icon from "./Icon";

const buttonBase = "inline-flex items-center justify-center gap-2 min-h-11 rounded-xl border border-border px-4 py-3 text-sm font-medium hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:opacity-50";
export const todayButton = `${buttonBase} bg-surface-2`;
export const todayPrimaryButton = `${buttonBase} bg-accent text-accent-ink`;

function TodayDetails({ prompt, line, scope, source }: { prompt: TodayPrompt; line: string; scope: string; source?: string }) {
  const [card, setCard] = useState<RichReviewCard | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(false);
    loadTodayDetails(scope, prompt, line, source).then(result => { if (alive) setCard(result); })
      .catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [prompt, line, scope, source, retry]);
  if (error) return <div role="status">
    <p>Extra details could not load. You can still rate your original recall.</p>
    <button className={todayButton} onClick={() => setRetry(n => n + 1)}>Retry details</button>
  </div>;
  if (!card) return <p role="status">Loading Savi details…</p>;
  const sections = splitCardSections(card.html);
  return <div className="space-y-4">
    <p className="text-xs text-muted">{card.enriched ? "Dictionary details and saved AI explanations" : "Dictionary details"}. The target answer above is what you are grading.</p>
    {Object.entries(cardSections).filter(([key]) => key !== "audio" && key !== "screenshot").map(([key, label]) => {
      const elements = sections[key as keyof typeof cardSections];
      if (!elements?.length) return null;
      return <section key={key} className="space-y-2">
        <h3 className="font-medium">{label}{key === "pitch" ? " · AI suggestion" : ""}</h3>
        {elements.map((element, i) => safeCardNode(element, {}, i))}
      </section>;
    })}
  </div>;
}

/** The same prompt/answer/details shell for both existing schedule owners. */
export default function TodayReviewCard({ prompt, scope, busy, locked, sidecars, onGrade, onRemove }: {
  prompt: TodayPrompt; scope: string; busy: boolean; locked: boolean;
  sidecars: SidecarCache; onGrade: (rating: number) => void; onRemove: () => void;
}) {
  const listening = prompt.owner === "episode" && prompt.item.learningKind === "listening";
  const production = prompt.owner === "word" && prompt.card.direction === "production";
  const [revealed, setRevealed] = useState(prompt.owner === "word" && !!prompt.continueRevealed);
  const multipleMeanings = prompt.owner === "word" && (prompt.recallSenses?.length ?? 0) > 1;
  const [details, setDetails] = useState(false);
  const [allGrades, setAllGrades] = useState(false);
  const [origin, setOrigin] = useState<TodayOrigin | null>(null);
  const [audioState, setAudioState] = useState<"idle" | "loading" | "playing">("idle");
  const [heard, setHeard] = useState(false);
  const [audioError, setAudioError] = useState("");
  const audio = useRef<HTMLAudioElement | null>(null);
  const revoke = useRef<(() => void) | undefined>(undefined);
  const generation = useRef(0);
  useEffect(() => {
    let alive = true;
    void resolveTodayOrigin(prompt, sidecars)
      .then(result => { if (alive && todayScope() === scope) setOrigin(result); })
      .catch(() => { if (alive && todayScope() === scope) setOrigin({ label: "Origin recording unavailable", line: null }); });
    return () => { alive = false; };
  }, [prompt, scope, sidecars]);
  useEffect(() => {
    return () => {
      generation.current++;
      disposePlaybackAudio(audio.current); revoke.current?.();
    };
  }, [prompt, scope]);
  const line = origin?.line;
  const sentence = prompt.owner === "episode" ? prompt.item.lineText : line?.text ?? "";
  async function play() {
    if (audioState === "loading" || todayScope() !== scope) return;
    if (audioState === "playing") { audio.current?.pause(); setAudioState("idle"); return; }
    const request = ++generation.current;
    setAudioState("loading"); setAudioError("");
    try {
      const clip = prompt.owner === "episode" ? await reviewAudio(prompt.item, { prepareReview: false })
        : line ? { ...await resolveAudioUrl(line.episode), startMs: line.startMs, endMs: line.endMs } : null;
      if (request !== generation.current || todayScope() !== scope) { clip?.revoke?.(); return; }
      if (!clip) throw Error("missing audio");
      disposePlaybackAudio(audio.current); revoke.current?.(); revoke.current = clip.revoke;
      const player = createPlaybackAudio(clip.url, { startMs: clip.startMs, endMs: clip.endMs });
      audio.current = player;
      const active = () => request === generation.current && todayScope() === scope;
      const failed = () => { if (active()) { setAudioState("idle"); setAudioError("Audio could not play. Try again or finish this session."); } };
      player.addEventListener("playing", () => { if (active()) { setAudioState("playing"); setHeard(true); } });
      player.addEventListener("pause", () => { if (active()) setAudioState("idle"); });
      player.addEventListener("ended", () => { if (active()) setAudioState("idle"); });
      player.addEventListener("error", failed);
      player.addEventListener("loadedmetadata", () => {
        if (!active()) return;
        player.currentTime = clip.startMs / 1000;
        void player.play().catch(failed);
      }, { once: true });
      player.addEventListener("timeupdate", () => { if (player.currentTime >= clip.endMs / 1000) player.pause(); });
      player.load();
    } catch {
      if (request === generation.current && todayScope() === scope) {
        setAudioState("idle"); setAudioError("Original audio is unavailable. Try again or finish this session.");
      }
    }
  }
  const grades = allGrades ? GRADES : GRADES.filter(g => g.rating === 1 || g.rating === 3);
  return <article className="today-card space-y-5 border border-border bg-surface p-5 sm:p-8" aria-label="Today review card">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
      <span className="today-card-origin"><Icon name="captions" size={18} /><span>{prompt.owner === "episode" ? [prompt.item.show, prompt.item.episodeTitle].filter(Boolean).join(" · ") || "Origin not recorded" : origin?.label ?? "Loading origin…"}</span></span>
      <span className="today-card-kind">{listening ? "Listening" : production ? "Production" : "Meaning recall"}</span>
    </div>
    <p className="text-sm text-muted">{listening ? "Listen, then recall the meaning." : production ? "Recall the word." : multipleMeanings ? "Recall as many meanings as you can, then grade each meaning." : "Recall the meaning of this target."}</p>
    {!listening && <p className="today-card-target break-words font-medium" lang={production ? undefined : prompt.lang}>{production ? prompt.answer : prompt.target || sentence}</p>}
    {(!production || revealed) && (prompt.owner === "episode" || line) && <button
      className={`${todayButton} today-card-audio`} onClick={() => void play()} disabled={audioState === "loading" || busy || locked}>
      <Icon name={audioState === "playing" ? "pause" : "play"} size={16} />
      {audioState === "loading" ? "Loading audio…" : audioState === "playing" ? "Pause audio" : "Play original audio"}
    </button>}
    {prompt.owner === "word" && !line && <p className="text-xs text-muted">{origin ? "Original sentence audio is unavailable for this saved encounter." : "Looking for the original sentence and audio…"}</p>}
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
        {sentence ? <section aria-label="Original sentence" className="space-y-2">
          <h3 className="text-sm text-muted">Original sentence</h3>
          <p className="whitespace-pre-wrap break-words rounded-xl bg-surface-2 p-4 text-lg" lang={prompt.lang}>{sentence}</p>
        </section> : <p className="text-sm text-muted">{origin ? "The original sentence is not available for this saved encounter." : "Loading original sentence…"}</p>}
        <p className="text-sm text-muted">Rate what you recalled before revealing the answer.</p>
        <div className={`grid gap-2 ${allGrades ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2"}`}>
          {grades.map(g => <button key={g.rating} className={g.rating === 3 ? todayPrimaryButton : todayButton}
            disabled={busy || locked} onClick={() => onGrade(g.rating)}>{g.label}</button>)}
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={allGrades} onChange={e => setAllGrades(e.target.checked)} />Show Hard and Easy
        </label>
        {prompt.lang === "ja" && prompt.target.trim() && <details onToggle={e => setDetails(e.currentTarget.open)} className="border-t border-border pt-3">
          <summary className="min-h-11 cursor-pointer py-3 text-accent">More details</summary>
          {details && <TodayDetails prompt={prompt} line={sentence} scope={scope} source={origin?.source} />}
        </details>}
      </section>}
    <div className="today-card-remove border-t border-border pt-4">
      <button className={todayButton} disabled={busy || locked} onClick={onRemove}><Icon name="check" size={16} />Remove from review</button>
      <p className="text-xs text-muted">Mark {listening ? "this listening item" : "this target"} as known and stop including it in Today. Your past reviews are kept.</p>
    </div>
  </article>;
}
