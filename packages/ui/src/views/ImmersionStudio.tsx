import LoadingLabel from "./LoadingLabel";
import PageHeader from "./PageHeader";
import SettingsGroup from "./SettingsGroup";
import FaultNotice from "./FaultNotice";
import Icon from "./Icon";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { toSaviError, type SaviError } from "../lib/saviError";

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
const momentNav =
  "grid size-12 shrink-0 place-items-center rounded-lg bg-surface-2 " +
  "text-text disabled:opacity-40";
export default function ImmersionStudio({ onBack }: { onBack: () => void }) {
  const lang = useAppLang();
  const [mode, setMode] = useState<ImmersionMode>("watch");
  const [tab, setTab] = useState("listen");
  const [episodes, setEpisodes] = useState<LibraryEpisode[]>([]);
  const [episodeId, setEpisodeId] = useState("");
  const [sidecar, setSidecar] = useState<Sidecar | null>(null);
  const [index, setIndex] = useState(0);
  const [continueQueue, setContinueQueue] = useState(false);
  const [autoplayId, setAutoplayId] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [audio, setAudio] = useState<ResolvedAudio | null>(null);
  const [audioFault, setAudioFault] = useState<SaviError | null>(null);
  const [captionFault, setCaptionFault] = useState<SaviError | null>(null);
  const [libraryFault, setLibraryFault] = useState<SaviError | null>(null);
  const [audioAttempt, retryAudio] = useState(0);
  const [captionAttempt, retryCaptions] = useState(0);
  const [libraryAttempt, retryLibrary] = useState(0);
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
  const modeRevision = useRef(0);
  const coachGeneration = useRef(0);
  const [practicePrompt, setPracticePrompt] = useState("");
  const episode = episodes.find((e) => e.id === episodeId);
  const related = useMemo(
    () => (episode ? relatedEpisodes(episodes, episode) : []),
    [episodes, episode],
  );
  const lines = sidecar?.lines ?? [];
  const line = lines[index];
  const scene = coherentScene(lines, index);
  const canPlay = !!audio && !audioFault;
  useEffect(() => {
    let live = true;
    setLoading(true);
    setLibraryFault(null);
    setEpisodes([]);
    setEpisodeId("");
    setNotice("");
    setError("");
    setCorpus([]);
    setSearched([]);
    setScopeCount(0);
    setBusy(false);
    void immersionLibrary()
      .then((library) => {
        if (!live) return;
        const eps = library.episodes.filter((e) => e.lang === lang);
        if (!eps.length && library.warnings.length) {
          throw Error(library.warnings.join(" "));
        }
        setEpisodes(eps);
        setEpisodeId(eps[0]?.id ?? "");
        setNotice(library.warnings.join(" "));
      })
      .catch((e) => {
        if (live)
          setLibraryFault(
            toSaviError(e, {
              component: "ui.immersion",
              code: "recordings_unloadable",
            }),
          );
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
      coachGeneration.current++;
      player.current?.pause();
    };
  }, [lang, libraryAttempt]);
  useEffect(() => {
    let live = true;
    const revision = modeRevision.current;
    void api
      .getSettings()
      .then(({ settings }) => {
        if (!live || modeRevision.current !== revision) return;
        const saved = settings.saviImmersionMode?.value;
        if (saved === "watch" || saved === "explore" || saved === "listen")
          setMode(saved);
      })
      .catch(() => {
        // The default viewing mode also works with local recordings offline.
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    coachGeneration.current++;
    setPracticePrompt("");
    setBusy(false);
    setError("");
    rangeEnd.current = null;
    seekTo.current = null;
    setIndex(0);
    setRevealed(mode === "explore");
    setAnswer(null);
    setResponse("");
  }, [episode]);
  useEffect(() => {
    let live = true;
    let resolved: ResolvedAudio | null = null;
    setAudio(null);
    setAudioFault(null);
    if (episode)
      void resolveAudioUrl(episode)
        .then((source) => {
          if (!live) {
            source.revoke?.();
            return;
          }
          resolved = source;
          setAudio(source);
        })
        .catch((e) => {
          if (live)
            setAudioFault(
              toSaviError(e, {
                component: "ui.immersion",
                code: "audio_unloadable",
              }),
            );
        });
    return () => {
      live = false;
      player.current?.pause();
      resolved?.revoke?.();
    };
  }, [episode, audioAttempt]);
  useEffect(() => {
    let live = true;
    setSidecar(null);
    setCaptionFault(null);
    if (episode)
      void resolveSidecar(episode)
        .then((captions) => {
          if (live) setSidecar(captions);
        })
        .catch((e) => {
          if (live)
            setCaptionFault(
              toSaviError(e, {
                component: "ui.immersion",
                code: "transcript_unloadable",
              }),
            );
        });
    return () => {
      live = false;
    };
  }, [episode, captionAttempt]);
  useEffect(() => {
    setRevealed(mode === "explore");
    setAnswer(null);
    setResponse("");
    setPracticePrompt("");
    coachGeneration.current++;
  }, [index, mode]);
  async function changeMode(next: ImmersionMode) {
    modeRevision.current++;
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
    if (!p || (!whole && !line)) return;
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
          if (gen !== coachGeneration.current) return;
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
      <PageHeader title="Immersion practice" onBack={onBack} />
      <nav
        aria-label="Immersion activities"
        className="grid grid-cols-2 gap-2 sm:grid-cols-4"
      >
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
        <p>
          <LoadingLabel>Loading your recordings…</LoadingLabel>
        </p>
      ) : libraryFault ? (
        <div className={panel}>
          <FaultNotice fault={libraryFault} />
          <button className={btn} onClick={() => retryLibrary((n) => n + 1)}>
            Retry recordings
          </button>
        </div>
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
              onChange={(e) => {
                setAutoplayId("");
                setEpisodeId(e.target.value);
              }}
            >
              {episodes.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.show ? `${e.show} · ` : ""}
                  {e.title}
                </option>
              ))}
            </select>
          </label>
          {audio && !audioFault && (
            <audio
              ref={player}
              controls
              src={audio.url}
              className="w-full"
              onError={(e) => {
                const cause = e.currentTarget.error;
                setAudioFault(
                  toSaviError(cause?.message || "Media error", {
                    component: "ui.immersion",
                    code: "audio_unloadable",
                    facts: { mediaCode: cause?.code ?? 0 },
                  }),
                );
              }}
              onEnded={() => {
                if (continueQueue && episode) {
                  const next = related.find(
                    (e) => episodes.indexOf(e) > episodes.indexOf(episode),
                  );
                  if (next) {
                    setAutoplayId(next.id);
                    setEpisodeId(next.id);
                  } else setNotice("End of this familiar-show queue.");
                }
              }}
              onLoadedMetadata={() => {
                if (autoplayId === episodeId && player.current) {
                  setAutoplayId("");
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
          {audioFault && (
            <div className={panel}>
              <FaultNotice fault={audioFault} />
              <button className={btn} onClick={() => retryAudio((n) => n + 1)}>
                Retry audio
              </button>
            </div>
          )}
          {captionFault && (
            <div className={panel}>
              <FaultNotice fault={captionFault} />
              <button
                className={btn}
                onClick={() => retryCaptions((n) => n + 1)}
              >
                Retry subtitles
              </button>
            </div>
          )}
          {!sidecar &&
            !captionFault &&
            (tab === "listen" || tab === "speak") && (
              <p role="status">
                <LoadingLabel>Loading dialogue…</LoadingLabel>
              </p>
            )}
          {sidecar && !lines.length && (
            <p>This recording has no subtitle lines.</p>
          )}
          {tab === "discover" && episode ? (
            <div className={panel}>
              <h2 className="text-xl font-medium">More from this show</h2>
              {related.length ? (
                related.map((e) => (
                  <button
                    key={e.id}
                    className={btn}
                    onClick={() => {
                      setAutoplayId("");
                      setEpisodeId(e.id);
                      setTab("listen");
                    }}
                  >
                    {e.title}
                  </button>
                ))
              ) : (
                <p className="text-muted">
                  No other recordings from this show were found.
                </p>
              )}
              <button
                className={btn}
                disabled={!canPlay}
                onClick={() => {
                  setTab("listen");
                  void play(true);
                }}
              >
                Replay this episode
              </button>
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
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="mr-auto text-lg font-medium">
                  Moment{" "}
                  <span className="whitespace-nowrap tabular-nums">
                    {index + 1} of {lines.length}
                  </span>
                </h2>
                <div className="flex gap-1">
                  <button
                    className={momentNav}
                    aria-label="Previous moment"
                    disabled={index === 0 || busy}
                    onClick={() => selectLine(index - 1)}
                  >
                    <Icon name="skip-back" size={20} />
                  </button>
                  <button
                    className={momentNav}
                    aria-label="Next moment"
                    disabled={index >= lines.length - 1 || busy}
                    onClick={() => selectLine(index + 1)}
                  >
                    <Icon name="skip-forward" size={20} />
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  className={
                    "min-h-12 grow rounded-lg bg-accent px-3 py-2 " +
                    "font-medium text-bg disabled:opacity-50"
                  }
                  disabled={!canPlay}
                  onClick={() => void play()}
                >
                  Hear the scene
                </button>
                <button
                  className={`${btn} grow min-h-12`}
                  aria-expanded={revealed}
                  onClick={() => setRevealed(!revealed)}
                >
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
                  className="flex min-h-12 items-center gap-2 px-1 text-accent"
                  disabled={busy}
                  onClick={() => void saveMoment()}
                >
                  <Icon name="flag" size={16} /> Bookmark this moment
                </button>
                {revealed && (
                  <button
                    className={btn}
                    disabled={busy}
                    onClick={() => void saveMoment(undefined, true)}
                  >
                    Save for listening practice
                  </button>
                )}
              </div>
              {tab === "speak" && (
                <>
                  <p>
                    Listen to the scene, then try a reply in your own words.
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
                    Feedback sends the scene text and your reply to Savi’s AI
                    provider. Your review grades stay the same.
                  </p>
                </>
              )}
            </article>
          ) : null}
          {tab === "search" && (
            <div className={panel}>
              <h2 className="text-xl font-medium">How did they say it?</h2>
              <p>Find how a speaker expresses an idea in your recordings.</p>
              <label className="flex flex-col gap-2">
                What do you want to express?
                <input
                  className={btn}
                  value={intention}
                  onChange={(e) => setIntention(e.target.value)}
                  placeholder="Politely decline an offer"
                  aria-label="Intention"
                />
              </label>
              <button
                className={btn}
                disabled={busy || !intention.trim()}
                onClick={() => void ask("search")}
              >
                {busy ? (
                  <LoadingLabel>Working…</LoadingLabel>
                ) : (
                  "Search my recorded dialogue"
                )}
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
      <SettingsGroup title="Practice settings" icon="sliders">
        <h2 className="font-medium">Viewing mode</h2>
        <div className="flex flex-wrap gap-2" aria-label="Immersion mode">
          {(["watch", "explore", "listen"] as const).map((m) => (
            <button
              key={m}
              className={
                `${btn} aria-pressed:bg-accent-dim ` +
                "aria-pressed:text-accent aria-pressed:border-accent"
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
            ? "Watch with manual bookmarks and no automatic word prompts."
            : mode === "explore"
              ? "Explore expressions. AI uses paused hovers only with consent."
              : "Listen first, then reveal the dialogue."}{" "}
          This also applies to the browser extension.
        </p>
        {episode && (
          <>
            <label className="flex min-h-12 items-center gap-3">
              <input
                type="checkbox"
                checked={continueQueue}
                onChange={(e) => setContinueQueue(e.target.checked)}
              />
              Autoplay the next episode of this show
            </label>
            <button
              className={btn}
              disabled={!canPlay}
              onClick={() => void play(true)}
            >
              Play episode from the beginning
            </button>
          </>
        )}
      </SettingsGroup>
    </div>
  );
}
