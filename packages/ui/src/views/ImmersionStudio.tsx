import { useEffect, useRef, useState } from "react";
import { api } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import {
  immersionLibrary,
  coherentScene,
  relatedEpisodes,
  type ImmersionMode,
} from "../lib/immersion";
import {
  resolveAudioUrl,
  resolveSidecar,
  type ResolvedAudio,
} from "../lib/audioSource";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { Sidecar, SidecarLine } from "../lib/types";
import { watchReviewRequest } from "../lib/watchReview";
import { navigate } from "../lib/navigation";

type RecordedLine = { id: string; episode: LibraryEpisode; line: SidecarLine };
type Answer = {
  sourceIds: string[];
  explanation: string;
  prompt: string;
  feedback: string;
  alternatives: string[];
};
const btn =
  "rounded-lg border border-border bg-surface-2 px-4 py-2 text-text " +
  "disabled:opacity-50";
const panel =
  "rounded-xl border border-border bg-surface p-5 flex flex-col gap-4";
export default function ImmersionStudio({ onBack }: { onBack: () => void }) {
  const lang = useAppLang();
  const [mode, setMode] = useState<ImmersionMode>("watch");
  const [tab, setTab] = useState("listen");
  const [episodes, setEpisodes] = useState<LibraryEpisode[]>([]);
  const [episodeId, setEpisodeId] = useState("");
  const [sidecar, setSidecar] = useState<Sidecar | null>(null);
  const [index, setIndex] = useState(0);
  const [continueQueue, setContinueQueue] = useState(false);
  const [resumeWhole, setResumeWhole] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [audio, setAudio] = useState<ResolvedAudio | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [intention, setIntention] = useState("");
  const [response, setResponse] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [model, setModel] = useState("");
  const [searched, setSearched] = useState<RecordedLine[]>([]);
  const [corpus, setCorpus] = useState<RecordedLine[]>([]);
  const [scopeCount, setScopeCount] = useState(0);
  const player = useRef<HTMLAudioElement | null>(null);
  const rangeEnd = useRef<number | null>(null);
  const seekTo = useRef<number | null>(null);
  const generation = useRef(0);
  const coachGeneration = useRef(0);
  const [practicePrompt, setPracticePrompt] = useState("");
  const episode = episodes.find((e) => e.id === episodeId);
  const lines = sidecar?.lines ?? [];
  const line = lines[index];
  const scene = coherentScene(lines, index);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setCorpus([]);
    setSearched([]);
    setScopeCount(0);
    setBusy(false);
    void Promise.all([immersionLibrary(), api.getSettings()])
      .then(([library, settings]) => {
        if (!live) return;
        const eps = library.episodes.filter((e) => e.lang === lang);
        setEpisodes(eps);
        setEpisodeId(eps[0]?.id ?? "");
        setNotice(library.warnings.join(" "));
        const saved = settings.settings.saviImmersionMode?.value;
        if (saved === "watch" || saved === "explore" || saved === "listen")
          setMode(saved);
      })
      .catch((e) => live && setError(String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
      generation.current++;
      coachGeneration.current++;
      player.current?.pause();
    };
  }, [lang]);
  useEffect(() => {
    const gen = ++generation.current;
    coachGeneration.current++;
    setPracticePrompt("");
    setBusy(false);
    let resolved: ResolvedAudio | null = null;
    player.current?.pause();
    setAudio(null);
    setSidecar(null);
    setIndex(0);
    setRevealed(mode === "explore");
    setAnswer(null);
    setResponse("");
    if (episode)
      void Promise.all([resolveSidecar(episode), resolveAudioUrl(episode)])
        .then(([s, a]) => {
          resolved = a;
          if (gen !== generation.current) {
            a.revoke?.();
            return;
          }
          setSidecar(s);
          setAudio(a);
          setError("");
        })
        .catch((e) => gen === generation.current && setError(String(e)));
    return () => {
      generation.current++;
      coachGeneration.current++;
      player.current?.pause();
      resolved?.revoke?.();
    };
  }, [episodeId]);
  useEffect(() => {
    setRevealed(mode === "explore");
    setAnswer(null);
    setResponse("");
    setPracticePrompt("");
    coachGeneration.current++;
  }, [index, mode]);
  async function changeMode(next: ImmersionMode) {
    setBusy(true);
    setError("");
    try {
      const result = await api.putSetting(
        "saviImmersionMode",
        next,
        Date.now(),
      );
      if (
        result.value === "watch" ||
        result.value === "explore" ||
        result.value === "listen"
      )
        setMode(result.value);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function play(whole = false) {
    const p = player.current;
    if (!p || !line) return;
    const from = whole ? 0 : scene[0].startMs;
    rangeEnd.current = whole ? null : scene[scene.length - 1].endMs / 1000;
    seekTo.current = from / 1000;
    try {
      if (p.readyState >= 1) {
        p.currentTime = from / 1000;
        seekTo.current = null;
      }
      await p.play();
    } catch {
      setError(
        "Audio could not start. Use the player's play control to retry.",
      );
    }
  }
  async function saveMoment(source?: RecordedLine, listening = false) {
    const l = source?.line ?? line,
      e = source?.episode ?? episode;
    if (!l || !e) return;
    setBusy(true);
    setError("");
    try {
      const saved = await watchReviewRequest<{ id: string }>("", "POST", {
        lang,
        episodeId: e.id,
        show: e.show ?? "",
        episodeTitle: e.title,
        lineStartMs: l.sourceStartMs,
        lineEndMs: l.sourceStartMs + l.endMs - l.startMs,
        lineText: l.text,
        kind: "bookmark",
        context: source
          ? []
          : scene
              .filter((v) => v !== l)
              .slice(0, 4)
              .map((v) => v.text),
      });
      if (listening)
        await watchReviewRequest(`/${saved.id}`, "PUT", {
          rating: "listening",
          actionId: crypto.randomUUID(),
        });
      setNotice(
        listening
          ? "Saved as a listening candidate. Add it to review when you want."
          : "Moment bookmarked. It has no review deadline.",
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function ask(task: "search" | "prompt" | "feedback") {
    if (!episode) return;
    const gen = ++coachGeneration.current;
    setBusy(true);
    setError("");
    setAnswer(null);
    try {
      let records: RecordedLine[] = [];
      if (task === "search") {
        records = corpus;
        if (!records.length) {
          const loaded: RecordedLine[] = [];
          for (const [eidx, ep] of episodes.entries()) {
            if (gen !== coachGeneration.current) return;
            try {
              const sc = await resolveSidecar(ep);
              loaded.push(
                ...sc.lines.map((l) => ({
                  id: `${eidx}:${l.index}`,
                  episode: ep,
                  line: l,
                })),
              );
            } catch {
              /* Report exact indexed scope below. */
            }
          }
          records = loaded;
          setCorpus(loaded);
        }
        // Bound provider context honestly; prioritize literal matches, then the
        // current episode. Semantic search never claims whole-library scope.
        const q = intention.trim().toLocaleLowerCase();
        records = [...records].sort(
          (a, b) =>
            Number(b.line.text.toLocaleLowerCase().includes(q)) -
              Number(a.line.text.toLocaleLowerCase().includes(q)) ||
            Number(b.episode.id === episodeId) -
              Number(a.episode.id === episodeId),
        );
        let bytes = 0;
        records = records
          .filter((r) => {
            if (
              r.line.text.length > 330 ||
              bytes + r.line.text.length * 3 > 48000
            )
              return false;
            bytes += r.line.text.length * 3;
            return true;
          })
          .slice(0, 300);
      } else
        records = scene.map((l) => ({
          id: `scene:${l.index}`,
          episode,
          line: l,
        }));
      if (!records.length)
        throw new Error(
          "No recorded subtitle lines are available for this request.",
        );
      setScopeCount(records.length);
      const result = await watchReviewRequest<{
        answer: Answer;
        model: string;
      }>("/scene", "POST", {
        task,
        language: lang,
        intention:
          task === "search"
            ? intention
            : practicePrompt || "A natural response in this scene",
        response,
        lines: records.map((r) => ({ id: r.id, text: r.line.text })),
      });
      if (gen !== coachGeneration.current) return;
      setAnswer(result.answer);
      if (task === "prompt") setPracticePrompt(result.answer.prompt);
      setModel(result.model);
      setSearched(
        records.filter((r) => result.answer.sourceIds.includes(r.id)),
      );
    } catch (e) {
      if (gen === coachGeneration.current) setError(String(e));
    } finally {
      if (gen === coachGeneration.current) setBusy(false);
    }
  }
  function selectLine(next: number) {
    player.current?.pause();
    rangeEnd.current = null;
    seekTo.current = null;
    setIndex(Math.max(0, Math.min(lines.length - 1, next)));
  }
  return (
    <div className="mx-auto max-w-4xl p-6 flex flex-col gap-5">
      <button className={`${btn} self-start`} onClick={onBack}>
        Back to Review
      </button>
      <h1 className="text-2xl font-semibold">Keep the language close</h1>
      <p className="text-muted">
        Return to scenes you enjoyed. Listen, explore an expression, or try a
        response when you feel like it.
      </p>
      <div className="flex flex-wrap gap-2" aria-label="Immersion mode">
        {(["watch", "explore", "listen"] as const).map((m) => (
          <button
            key={m}
            className={
              `${btn} aria-pressed:bg-accent-dim ` +
              `aria-pressed:text-accent aria-pressed:border-accent`
            }
            aria-pressed={m === mode}
            disabled={busy}
            onClick={() => void changeMode(m)}
          >
            {m[0].toUpperCase() + m.slice(1)}
          </button>
        ))}
      </div>
      <p className="text-sm text-muted">
        {mode === "watch"
          ? "Watch quietly. Automatic target cards and hover mining stay out " +
            "of the way; deliberate bookmarks remain available."
          : mode === "explore"
            ? "Explore expressions and optionally let AI assess paused " +
              "hovers. Your existing hover-consent setting still applies."
            : "Listen to the original scene first. Reveal text whenever you " +
              "want, then hear it again. No penalty for needing support."}{" "}
        This preference also applies to the updated browser extension.
      </p>
      <nav className="flex flex-wrap gap-2">
        {[
          ["listen", "Listen again"],
          ["discover", "What next?"],
          ["search", "Find an expression"],
          ["speak", "Try saying it"],
        ].map(([key, label]) => (
          <button
            className={
              `${btn} aria-pressed:bg-accent-dim ` +
              `aria-pressed:text-accent aria-pressed:border-accent`
            }
            key={key}
            aria-pressed={tab === key}
            onClick={() => {
              coachGeneration.current++;
              setBusy(false);
              setTab(key);
              setAnswer(null);
              setError("");
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {error && (
        <p role="alert" className="text-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-muted">
          {notice}
        </p>
      )}
      {loading ? (
        <p>Loading your recordings…</p>
      ) : episodes.length === 0 ? (
        <p>
          No recordings in this language yet. Record a subtitled scene, or
          enable Drive audio sync in Settings for recordings from another
          device.
        </p>
      ) : (
        <>
          <label className="flex flex-col gap-2">
            Recording{" "}
            <select
              className={`savi-select ${btn}`}
              value={episodeId}
              disabled={busy}
              onChange={(e) => setEpisodeId(e.target.value)}
            >
              {episodes.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.show ? `${e.show} · ` : ""}
                  {e.title}
                </option>
              ))}
            </select>
          </label>
          {audio && (
            <audio
              ref={player}
              controls
              src={audio.url}
              className="w-full"
              onEnded={() => {
                if (continueQueue && episode) {
                  const next = relatedEpisodes(episodes, episode).find(
                    (e) => episodes.indexOf(e) > episodes.indexOf(episode),
                  );
                  if (next) {
                    setResumeWhole(true);
                    setEpisodeId(next.id);
                  } else setNotice("End of this familiar-show queue.");
                }
              }}
              onLoadedMetadata={() => {
                if (resumeWhole && player.current) {
                  setResumeWhole(false);
                  rangeEnd.current = null;
                  void player.current
                    .play()
                    .catch(() =>
                      setNotice(
                        "Next recording is ready. Press play to continue.",
                      ),
                    );
                }
                if (player.current && seekTo.current !== null) {
                  player.current.currentTime = seekTo.current;
                  seekTo.current = null;
                }
              }}
              onTimeUpdate={() => {
                if (
                  player.current &&
                  rangeEnd.current !== null &&
                  player.current.currentTime >= rangeEnd.current
                ) {
                  player.current.pause();
                  rangeEnd.current = null;
                }
              }}
            />
          )}
          <label className="text-sm flex gap-2 items-center">
            <input
              type="checkbox"
              checked={continueQueue}
              onChange={(e) => setContinueQueue(e.target.checked)}
            />
            Continue with the next available recording of this show when the
            episode ends
          </label>
          {tab === "discover" && episode ? (
            <div className={panel}>
              <h2 className="text-xl font-medium">
                Stay with a familiar world
              </h2>
              <p>
                Another episode of the same show gives you recurring characters
                and language. These links use your recorded show metadata.
              </p>
              {relatedEpisodes(episodes, episode).length ? (
                relatedEpisodes(episodes, episode).map((e) => (
                  <button
                    key={e.id}
                    className={btn}
                    onClick={() => {
                      setEpisodeId(e.id);
                      setTab("listen");
                    }}
                  >
                    {e.title}
                  </button>
                ))
              ) : (
                <p className="text-muted">
                  No other recorded episode from this show yet. Continue the
                  show on your streaming service, or revisit this recording.
                </p>
              )}
              <button
                className={btn}
                onClick={() => {
                  setTab("listen");
                  void play(true);
                }}
              >
                Comfort option: replay this familiar episode
              </button>
              <p>
                For a stretch, choose a show you want to watch and use Savi's
                existing vocabulary simulation as a guide. Word overlap alone
                cannot measure how well you'll follow speech or the story.
              </p>
              <button
                className={btn}
                onClick={() => navigate({ page: "media", tab: "shows" })}
              >
                Explore shows and vocabulary overlap
              </button>
            </div>
          ) : null}
          {(tab === "listen" || tab === "speak") && line ? (
            <article className={panel}>
              <div className="flex justify-between gap-3">
                <button
                  className={btn}
                  disabled={index === 0 || busy}
                  onClick={() => selectLine(index - 1)}
                >
                  Previous moment
                </button>
                <span className="text-muted">
                  {index + 1} / {lines.length}
                </span>
                <button
                  className={btn}
                  disabled={index >= lines.length - 1 || busy}
                  onClick={() => selectLine(index + 1)}
                >
                  Next moment
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className={btn} onClick={() => void play()}>
                  Hear the scene
                </button>
                <button className={btn} onClick={() => void play(true)}>
                  Play familiar episode
                </button>
                <button className={btn} onClick={() => setRevealed(!revealed)}>
                  {revealed ? "Hide dialogue" : "Reveal dialogue"}
                </button>
              </div>
              {revealed && (
                <div lang={lang} className="space-y-3 text-lg">
                  {scene.map((l) => (
                    <p
                      key={l.index}
                      className={
                        l.index === line.index
                          ? "text-text font-medium"
                          : "text-muted"
                      }
                    >
                      {l.text}
                    </p>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  className={btn}
                  disabled={busy}
                  onClick={() => void saveMoment()}
                >
                  Bookmark this moment
                </button>
                {revealed && (
                  <button
                    className={btn}
                    disabled={busy}
                    onClick={() => void saveMoment(undefined, true)}
                  >
                    Meaning is clear; the sound was difficult
                  </button>
                )}
              </div>
              {tab === "speak" && (
                <>
                  <p>
                    Listen to the real scene first. Say a response out loud if
                    you want, then type it for feedback. There can be several
                    natural answers.
                  </p>
                  <button
                    className={btn}
                    disabled={busy}
                    onClick={() => void ask("prompt")}
                  >
                    Give me a situation from this scene
                  </button>
                  {practicePrompt && (
                    <p className="text-lg">{practicePrompt}</p>
                  )}
                  <label className="flex flex-col gap-2">
                    Your response
                    <textarea
                      className={`${btn} min-h-24`}
                      value={response}
                      onChange={(e) => setResponse(e.target.value)}
                      aria-label="Your response"
                      placeholder="Your response (optional)…"
                    />
                  </label>
                  <button
                    className={btn}
                    disabled={busy || !response.trim()}
                    onClick={() => void ask("feedback")}
                  >
                    Feedback when I'm ready
                  </button>
                  <p className="text-xs text-muted">
                    This sends the scene text and your response to Savi's strong
                    AI provider. Speaking practice does not change your review
                    grades.
                  </p>
                </>
              )}
            </article>
          ) : null}
          {tab === "search" && (
            <div className={panel}>
              <h2 className="text-xl font-medium">How did they say it?</h2>
              <p>
                Describe an intention, such as “politely turn down an offer” or
                “say something took longer than expected.” Results quote your
                recorded subtitles.
              </p>
              <label className="flex flex-col gap-2">
                What do you want to express?
                <input
                  className={btn}
                  value={intention}
                  onChange={(e) => setIntention(e.target.value)}
                  placeholder="What do you want to express?"
                  aria-label="Intention"
                />
              </label>
              <button
                className={btn}
                disabled={busy || !intention.trim()}
                onClick={() => void ask("search")}
              >
                {busy ? "Working…" : "Search my recorded dialogue"}
              </button>
              <p className="text-xs text-muted">
                Sends up to 300 recorded lines to strong AI per search,
                prioritizing literal matches and the selected episode.{" "}
                {scopeCount > 0
                  ? `Last request searched ${scopeCount} lines.`
                  : ""}
              </p>
            </div>
          )}
          {answer && (
            <div className={panel}>
              {answer.explanation && <p>{answer.explanation}</p>}
              {answer.feedback && <p>{answer.feedback}</p>}
              {tab === "search" &&
                searched.map((r) => (
                  <div key={r.id} className="border-t border-border pt-3">
                    <p lang={lang} className="text-lg">
                      {r.line.text}
                    </p>
                    <p className="text-sm text-muted">
                      {r.episode.show} · {r.episode.title}
                    </p>
                    <button
                      className={btn}
                      disabled={busy}
                      onClick={() => void saveMoment(r)}
                    >
                      Bookmark
                    </button>
                  </div>
                ))}
              {answer.alternatives.length > 0 && (
                <details>
                  <summary>Other ways to say it (AI examples)</summary>
                  {answer.alternatives.map((a, i) => (
                    <p key={i} lang={lang}>
                      {a}
                    </p>
                  ))}
                </details>
              )}
              <p className="text-xs text-muted">
                {model} · Generated guidance can be mistaken; original subtitle
                quotations are shown separately.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
