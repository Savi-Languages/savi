import LocalReply from "./LocalReply";
import { optionalAccountSubject } from "../lib/accountSubject";
import { useStudyProgress } from "../lib/studyProgress";
import { listeningReviewItem } from "../lib/readingStudy";
import LoadingLabel from "./LoadingLabel";
import PracticeHome from "./PracticeHome";
import ReadingDialog from "./ReadingDialog";
import SubtitleContext from "./SubtitleContext";
import "../coast/practice.css";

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
export default function ImmersionStudio({ onBack }: { onBack: () => void }) {
  const lang = useAppLang();
  const [mode, setMode] = useState<ImmersionMode>("watch");
  const [tab, setTab] = useState("home");
  const [preferences, configure] = useState(false);
  const [playing, setPlaying] = useState(false);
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
  const [libraryWarning, warn] = useState("");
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
  const history = useStudyProgress(
    tab !== "home" && (!!line || tab === "search"),
  );
  const [saving, setSaving] = useState<string>();
  const savedMoment = (e: LibraryEpisode, l: SidecarLine) =>
    history.status({
      lang: e.lang ?? lang,
      episodeId: e.id,
      focus: "",
      lineText: l.text,
      lineStartMs: l.sourceStartMs,
    });
  const moment = episode && line ? savedMoment(episode, line) : undefined;
  const scene = coherentScene(lines, index);
  const canPlay = !!audio && !audioFault;
  useEffect(() => {
    let live = true;
    setLoading(true);
    setLibraryFault(null);
    setEpisodes([]);
    setEpisodeId("");
    setNotice("");
    warn("");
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
        warn(library.warnings.join(" "));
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
    setNotice("");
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
    setNotice("");
    setBusy(false);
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
    if (!l || !e || busy) return;
    const state = savedMoment(e, l);
    if (listening ? state.listening : state.saved) return;
    const generation = coachGeneration.current;
    setBusy(true);
    setSaving(source?.id ?? (listening ? "listening" : "moment"));
    setNotice("");
    setError("");
    try {
      const target = listeningReviewItem(e, lang, l, [l], 0);
      await history.write(
        {
          ...target,
          context: source
            ? []
            : scene
                .filter((v) => v !== l)
                .slice(0, 4)
                .map((v) => v.text),
        },
        listening ? "listening" : "bookmark",
      );
      if (generation !== coachGeneration.current) return;
      setNotice(
        listening
          ? "Saved as a listening candidate. Add it to review when you want."
          : "Moment saved. It has no review deadline.",
      );
    } catch (e) {
      if (generation === coachGeneration.current) setError(String(e));
    } finally {
      if (generation === coachGeneration.current) {
        setSaving(undefined);
        setBusy(false);
      }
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

  function switchTab(next: string) {
    player.current?.pause();
    rangeEnd.current = null;
    seekTo.current = null;
    setAutoplayId("");
    coachGeneration.current++;
    setPlaying(false);
    setBusy(false);
    setPracticePrompt("");
    setResponse("");
    setNotice("");
    setTab(next);
    setAnswer(null);
    setError("");
  }
  useEffect(() => {
    function back(e: Event) {
      if (
        e.defaultPrevented ||
        tab === "home" ||
        preferences ||
        document.querySelector("dialog[open]")
      )
        return;
      e.preventDefault();
      switchTab("home");
    }
    window.addEventListener("savi:native-back", back);
    return () => window.removeEventListener("savi:native-back", back);
  }, [tab, preferences]);
  const titles: Record<string, string> = {
    home: "Practice",
    listen: "Listen to a moment",
    discover: "Connected viewing",
    search: "How did they say it?",
    speak: "Try a reply",
  };
  const autoplay = (
    <label className="subtitle-pref practice-autoplay">
      {preferences ? (
        <span>
          <strong>Play the next episode</strong>
          <small>
            Continue with the next available recording in this show.
          </small>
        </span>
      ) : (
        <span>Autoplay next episode</span>
      )}
      <input
        type="checkbox"
        role="switch"
        checked={continueQueue}
        onChange={(e) => setContinueQueue(e.target.checked)}
      />
    </label>
  );
  const choose = (id: string) => {
    setAutoplayId("");
    setEpisodeId(id);
    switchTab("listen");
  };
  const recording = (
    <label className="practice-recording">
      Recording
      <select
        aria-label="Recording"
        value={episodeId}
        disabled={busy}
        onChange={(e) => {
          setAutoplayId("");
          setEpisodeId(e.target.value);
        }}
      >
        {episodes.map((e) => (
          <option key={e.id} value={e.id}>
            {e.title}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="coast-practice" key={tab}>
      <button
        className="practice-back"
        aria-label={tab === "home" ? "Back" : "Back to Practice"}
        onClick={() => (tab === "home" ? onBack() : switchTab("home"))}
      >
        <Icon name="back" size={18} />
      </button>
      <header>
        <h1>{titles[tab]}</h1>
        {(tab === "home" || tab === "listen") && (
          <button
            aria-label="Immersion preferences"
            onClick={() => configure(true)}
          >
            <Icon name="sliders" size={20} />
          </button>
        )}
      </header>
      {preferences && (
        <ReadingDialog
          title="Immersion preferences"
          onClose={() => configure(false)}
        >
          <div className="subtitle-prefs">
            {(["watch", "explore", "listen"] as const).map((m, i) => (
              <label key={m} className="subtitle-pref">
                <span>
                  <strong>{["Watch", "Explore", "Listen"][i]}</strong>
                  <small>
                    {
                      [
                        "Keep subtitles out of the way until you ask for help.",
                        "Show dialogue and make expressions easy to inspect.",
                        "Hear the moment first, then reveal the words.",
                      ][i]
                    }
                  </small>
                </span>
                <input
                  type="radio"
                  name="immersion-mode"
                  aria-label={["Watch", "Explore", "Listen"][i]}
                  checked={mode === m}
                  disabled={busy}
                  onChange={() => void changeMode(m)}
                />
              </label>
            ))}
            {autoplay}
            <p>
              This choice also applies to the extension. Paused hover
              suggestions require separate consent.
            </p>
            {error && <p role="alert">{error}</p>}
          </div>
        </ReadingDialog>
      )}
      {error && !preferences && <p role="alert">{error}</p>}
      {libraryWarning && <p role="status">{libraryWarning}</p>}
      {notice && <p role="status">{notice}</p>}
      {tab === "home" && <PracticeHome episode={episode} change={switchTab} />}
      {tab !== "home" && (
        <>
          {" "}
          {loading ? (
            <p>
              <LoadingLabel>Loading your recordings…</LoadingLabel>
            </p>
          ) : libraryFault ? (
            <div className={panel}>
              <FaultNotice fault={libraryFault} />
              <button
                className={btn}
                onClick={() => retryLibrary((n) => n + 1)}
              >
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
              {audio && !audioFault && (
                <audio
                  ref={player}
                  hidden
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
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
                  <button
                    className={btn}
                    onClick={() => retryAudio((n) => n + 1)}
                  >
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

              {tab === "discover" && episode && (
                <>
                  <h2>{episode.show || "Your recordings"}</h2>
                  <button
                    className="practice-selection"
                    disabled={!canPlay}
                    onClick={() => {
                      setTab("listen");
                      setAutoplayId(episode.id);
                    }}
                  >
                    <i className="practice-art" />
                    <span>
                      {episode.title}
                      <small>Replay this episode</small>
                    </span>
                    <Icon name="refresh" size={18} />
                  </button>
                  {related.map((e) => (
                    <button
                      className="practice-selection"
                      key={e.id}
                      onClick={() => choose(e.id)}
                    >
                      <i className="practice-art" />
                      <span>
                        {e.title}
                        <small>{e.show}</small>
                      </span>
                      <Icon name="forward" size={16} />
                    </button>
                  ))}
                  {!related.length && (
                    <p>No other recordings from this show were found.</p>
                  )}
                  {autoplay}
                  <h2>Try another show</h2>
                  {episodes
                    .filter((e) => e.id !== episode.id && !related.includes(e))
                    .map((e) => (
                      <button
                        className="practice-selection"
                        key={e.id}
                        onClick={() => choose(e.id)}
                      >
                        <i className="practice-art" />
                        <span>
                          {e.title}
                          <small>{e.show}</small>
                        </span>
                        <Icon name="forward" size={16} />
                      </button>
                    ))}
                </>
              )}
              {tab === "listen" && (
                <>
                  <div className="practice-art" />
                  <div className="practice-episode">
                    <h2>{episode?.title}</h2>
                    {line && (
                      <small>
                        {index + 1} / {lines.length}
                      </small>
                    )}
                  </div>
                  {line && (
                    <>
                      <div className="practice-wave" aria-hidden="true">
                        {Array.from({ length: 72 }, (_, i) => (
                          <i
                            key={i}
                            data-active={i * lines.length < 72 * (index + 1)}
                            style={{
                              height: Math.round(
                                4 +
                                  36 *
                                    Math.abs(
                                      Math.sin(i / 7) * Math.cos(i / 17),
                                    ),
                              ),
                            }}
                          />
                        ))}
                      </div>
                      <div className="practice-transport">
                        <button
                          aria-label="Previous moment"
                          disabled={index === 0 || busy}
                          onClick={() => selectLine(index - 1)}
                        >
                          <Icon name="skip-back" size={22} />
                        </button>
                        <button
                          aria-label={playing ? "Pause" : "Hear the scene"}
                          disabled={!canPlay}
                          onClick={() =>
                            playing ? player.current?.pause() : void play()
                          }
                        >
                          <Icon name={playing ? "pause" : "play"} size={26} />
                        </button>
                        <button
                          aria-label="Next moment"
                          disabled={index >= lines.length - 1 || busy}
                          onClick={() => selectLine(index + 1)}
                        >
                          <Icon name="skip-forward" size={22} />
                        </button>
                      </div>
                    </>
                  )}
                  {recording}
                  {line && (
                    <>
                      <button
                        className="practice-soft"
                        aria-expanded={revealed}
                        onClick={() => setRevealed(!revealed)}
                      >
                        <Icon name="captions" size={18} />
                        {revealed ? "Hide dialogue" : "Reveal dialogue"}
                      </button>
                      {revealed && (
                        <div lang={lang} className="practice-dialogue">
                          {scene.map((l) => (
                            <p
                              key={l.index}
                              aria-current={l.index === line.index}
                            >
                              {l.text}
                            </p>
                          ))}
                        </div>
                      )}
                      <button
                        className="practice-item"
                        disabled={history.checking || busy || moment?.saved}
                        onClick={() => void saveMoment()}
                      >
                        <Icon name="flag" />
                        <span>
                          {busy && saving === "moment" ? (
                            <LoadingLabel>Saving…</LoadingLabel>
                          ) : moment?.saved ? (
                            "Moment saved"
                          ) : (
                            "Save this moment"
                          )}
                        </span>
                      </button>
                      <button
                        className="practice-item"
                        disabled={history.checking || busy || moment?.listening}
                        onClick={() => void saveMoment(undefined, true)}
                      >
                        <Icon name="headphones" />
                        <span>
                          {busy && saving === "listening" ? (
                            <LoadingLabel>Saving…</LoadingLabel>
                          ) : moment?.listening ? (
                            "Saved for listening practice"
                          ) : (
                            "Save for listening practice"
                          )}
                          <small>
                            I understood it, but the sound was difficult.
                          </small>
                        </span>
                      </button>
                    </>
                  )}
                  <button
                    className="practice-item"
                    disabled={!canPlay}
                    onClick={() => void play(true)}
                  >
                    <Icon name="play" />
                    <span>Play episode from the beginning</span>
                  </button>
                </>
              )}
              {tab === "speak" && line && (
                <>
                  <div className="practice-art small" />
                  <h2>{episode?.title}</h2>
                  <SubtitleContext
                    key={episodeId + index}
                    line={line.text}
                    lang={lang}
                    focus=""
                  />
                  <button
                    className="practice-soft"
                    disabled={busy}
                    onClick={() => void ask("prompt")}
                  >
                    <Icon name="speech" size={18} />
                    Give me a situation
                  </button>
                  {practicePrompt && (
                    <p className="text-lg">{practicePrompt}</p>
                  )}
                  <LocalReply
                    key={JSON.stringify([
                      api.baseUrl,
                      optionalAccountSubject(api.token),
                      episodeId,
                      index,
                      practicePrompt,
                      line.text,
                    ])}
                    pause={() => player.current?.pause()}
                  />
                  <label className="flex flex-col gap-2">
                    Your response
                    <textarea
                      placeholder="Write your reply…"
                      value={response}
                      onChange={(e) => setResponse(e.target.value)}
                      aria-label="Your response"
                    />
                  </label>
                  <button
                    className="practice-primary"
                    disabled={busy || !response.trim()}
                    onClick={() => void ask("feedback")}
                  >
                    Get feedback
                  </button>
                  <p className="text-xs text-muted">
                    Feedback sends the scene text and your reply to Soak’s AI
                    provider. Your review grades stay the same.
                  </p>

                  {recording}
                </>
              )}
              {tab === "search" && (
                <>
                  <label>
                    What do you want to express?
                    <input
                      value={intention}
                      onChange={(e) => setIntention(e.target.value)}
                      placeholder="Ask for directions politely"
                      aria-label="Intention"
                    />
                  </label>
                  <div className="practice-picks">
                    {["Order tea", "Ask for directions", "Ask for more"].map(
                      (s) => (
                        <button key={s} onClick={() => setIntention(s)}>
                          {s}
                        </button>
                      ),
                    )}
                  </div>
                  <button
                    className="practice-primary"
                    disabled={busy || !intention.trim()}
                    onClick={() => void ask("search")}
                  >
                    <Icon name="search" size={18} />
                    {busy ? "Working…" : "Find examples"}
                  </button>
                  <p>
                    Soak sends up to 300 recorded lines to your AI provider.
                    Literal matches and the current episode come first.{" "}
                    {scopeCount > 0 && "Last search: " + scopeCount + " lines."}
                  </p>
                  {!answer && <div className="practice-art" />}
                </>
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
                          disabled={
                            history.checking ||
                            busy ||
                            savedMoment(r.episode, r.line).saved
                          }
                          onClick={() => void saveMoment(r)}
                        >
                          {busy && saving === r.id ? (
                            <LoadingLabel>Saving…</LoadingLabel>
                          ) : savedMoment(r.episode, r.line).saved ? (
                            "Saved"
                          ) : (
                            "Save moment"
                          )}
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
                    {model} · Generated guidance can be mistaken; original
                    subtitle quotations are shown separately.
                  </p>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
