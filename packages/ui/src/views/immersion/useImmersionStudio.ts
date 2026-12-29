import { studyAccountRevision } from "../../lib/studyAccountRevision";
import { useStudyProgress } from "../../lib/studyProgress";
import { listeningReviewItem } from "../../lib/readingStudy";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/instances";
import { useAppLang } from "../../lib/appLang";
import {
  immersionLibrary,
  coherentScene,
  relatedEpisodes,
  type ImmersionMode,
} from "../../lib/immersion";
import {
  resolveAudioUrl,
  resolveSidecar,
  type ResolvedAudio,
} from "../../lib/audioSource";
import type { LibraryEpisode } from "../../lib/driveLibrary";
import type { Sidecar, SidecarLine } from "../../lib/types";
import { watchReviewRequest } from "../../lib/watchReview";
import { toSaviError, type SaviError } from "../../lib/saviError";
export type RecordedLine = {
  id: string;
  episode: LibraryEpisode;
  line: SidecarLine;
};
export type Answer = {
  sourceIds: string[];
  explanation: string;
  prompt: string;
  feedback: string;
  alternatives: string[];
};

export function useImmersionStudio() {
  const lang = useAppLang();
  const [owner] = useState(studyAccountRevision);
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
  const [replaceDraft, confirmReplacement] = useState(false);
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
    confirmReplacement(false);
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
  }, [index, mode]);
  // Loading the viewing preference does not change the selected dialogue.
  useEffect(() => {
    setAnswer(null);
    setResponse("");
    confirmReplacement(false);
    setPracticePrompt("");
    coachGeneration.current++;
    setNotice("");
    setBusy(false);
  }, [index]);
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
  function changeIntention(value: string) {
    setIntention(value);
    setAnswer(null);
    setSearched([]);
    setError("");
  }
  async function ask(task: "search" | "prompt" | "feedback") {
    if (!episode || (task !== "search" && !line)) return;
    const gen = ++coachGeneration.current;
    function checkOwner() {
      if (owner !== studyAccountRevision()) {
        setResponse("");
        setPracticePrompt("");
        throw Error("Account changed. Reopen Practice.");
      }
    }
    setBusy(true);
    setError("");
    setAnswer(null);
    try {
      let records: RecordedLine[] = [];
      checkOwner();
      const encoder = new TextEncoder();
      if (task === "feedback" && encoder.encode(response).length > 4000)
        throw Error("Your reply is too long. Shorten it and try again.");
      if (task === "search") {
        if (encoder.encode(intention).length > 2000)
          throw Error("Your search is too long. Shorten it and try again.");
        records = corpus;
        if (!records.length) {
          const loaded: RecordedLine[] = [];
          for (const [eidx, ep] of episodes.entries()) {
            if (gen !== coachGeneration.current) return;
            checkOwner();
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
          checkOwner();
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
      if (gen !== coachGeneration.current) return;
      checkOwner();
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
            : task === "feedback" && practicePrompt
              ? practicePrompt
              : `A natural response to subtitle line scene:${line.index}`,
        ...(task === "feedback" ? { response } : {}),
        lines: records.map((r) => ({ id: r.id, text: r.line.text })),
      });
      if (gen !== coachGeneration.current) return;
      checkOwner();
      const ids = result.answer.sourceIds;
      if (
        !Array.isArray(ids) ||
        (task !== "search" && !ids.length) ||
        ids.some((id) => !records.some((record) => record.id === id))
      )
        throw Error("The answer did not match the selected subtitles.");
      if (task === "prompt") {
        if (!result.answer.prompt?.trim())
          throw Error("No situation was returned. Please try again.");
        // This becomes the intention for the next feedback request.
        if (encoder.encode(result.answer.prompt).length > 2000)
          throw Error("The situation is too long. Please try again.");
        setPracticePrompt(result.answer.prompt);
        setResponse("");
      }
      setAnswer(result.answer);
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
    confirmReplacement(false);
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
  return {
    lang,
    busy,
    error,
    notice,
    navigation: {
      tab,
      setTab,
      preferences,
      configure,
      switchTab,
      mode,
      changeMode,
    },
    library: {
      episodes,
      episode,
      episodeId,
      setEpisodeId,
      related,
      loading,
      libraryFault,
      libraryWarning,
      retryLibrary,
    },
    playback: {
      playing,
      setPlaying,
      canPlay,
      play,
      player,
      audio,
      audioFault,
      setAudioFault,
      retryAudio,
      rangeEnd,
      seekTo,
      continueQueue,
      setContinueQueue,
      autoplayId,
      setAutoplayId,
      setNotice,
    },
    captions: {
      sidecar,
      lines,
      line,
      index,
      scene,
      captionFault,
      retryCaptions,
      selectLine,
      revealed,
      setRevealed,
    },
    moments: { history, saving, moment, savedMoment, saveMoment },
    coach: {
      ask,
      replaceDraft,
      confirmReplacement,
      practicePrompt,
      response,
      setResponse(value: string) {
        setResponse(value);
        setAnswer(null);
        setError("");
      },
      intention,
      setIntention: changeIntention,
      scopeCount,
      answer,
      searched,
      model,
    },
  };
}
