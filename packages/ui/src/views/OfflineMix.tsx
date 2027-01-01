import { useEffect, useRef, useState } from "react";
import { useLibraryRevision } from "../lib/libraryRevision";
import { mixListening } from "../lib/offlineMixListening";
import MixScene from "./MixScene";
import MixTransfer from "./MixTransfer";
import { focusFilter } from "../lib/offlineMixFocus";
import {
  createPlaybackAudio,
  disposePlaybackAudio,
  hasNativePlayback,
} from "../lib/playbackElement";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { ResolvedAudio } from "../lib/audioSource";
import { watchReviewRequest, type WatchReviewItem } from "../lib/watchReview";
import {
  candidates,
  checkMix,
  restoreMix,
  copies,
  lengthMs,
  mixMinutes,
  mixStorage,
  openMixSource,
  verifyMixSource,
  plan,
  type Copy,
  type Focus,
  type Mix,
  type MixRequest,
  type SavedMix,
} from "../lib/offlineMix";
import ChoiceGroup from "../coast/ChoiceGroup";
import ReadingDialog from "./ReadingDialog";
import "../coast/offline-mix.css";

const zero = { index: 0, offset: 0 };
const focusHelp = {
  recent: "Recordings dated within the last seven days.",
  difficult: "Lines you missed in your listening checks.",
  familiar: "Lines you understood in your listening checks.",
};
function time(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
const empty: SavedMix = {
  mix: { clips: [], total: 0, saved: 0, missing: 0 },
  position: zero,
};

function MixDuration({ mix }: { mix: Mix }) {
  const { request, total, saved } = mix;
  const target = request ? Number(request.minutes) * 60000 : 0;
  const savedGap = request ? target * Number(request.share) - saved : 0;
  // Round up a missing fraction so displayed time adds up to the goal.
  const gap = (ms: number) => time(Math.ceil(ms / 1000) * 1000);
  return (
    <>
      <h3>
        {time(total)} total · {time(saved)} saved
      </h3>
      {request?.focus && (
        <small>In this mix · {focusHelp[request.focus]}</small>
      )}
      {target > total && (
        <small>
          {gap(target - total)} short of {time(target)}.{" "}
          {savedGap > 0 && <>{gap(savedGap)} short on saved dialogue. </>}
          Only whole downloaded lines that fit are included.
        </small>
      )}
    </>
  );
}

export default function OfflineMix({
  episodes,
  owner,
  lang,
  close,
}: {
  episodes: LibraryEpisode[];
  owner: string;
  lang: string;
  close: () => void;
}) {
  const key = mixStorage(owner, lang);
  const [saved, update] = useState<SavedMix>(() => {
    try {
      return restoreMix(localStorage.getItem(key)) ?? empty;
    } catch {
      return empty;
    }
  });
  const { mix, position } = saved;
  const revision = useLibraryRevision();
  const [library, setLibrary] = useState<
    Awaited<ReturnType<typeof copies>> & {
      episodes: LibraryEpisode[];
      revision: number;
    }
  >();
  const local =
    library?.episodes === episodes && library.revision === revision
      ? library
      : undefined;
  const [length, minutes] = useState<MixRequest["minutes"]>(
    mix.request?.minutes ?? "5",
  );
  const [share, portion] = useState<MixRequest["share"]>(
    mix.request?.share ?? "0",
  );
  const [focus, setFocus] = useState<Focus | "any">(
    mix.request?.focus ?? "any",
  );
  const [error, fail] = useState("");
  const [unsaved, setUnsaved] = useState(false);
  const [timeLost, setTimeLost] = useState(false);
  const listening = useRef<ReturnType<typeof mixListening>>(undefined);
  const [playing, setPlaying] = useState(false);
  const playIntent = useRef(false);
  function run(next: boolean) {
    playIntent.current = next;
    setPlaying(next);
  }
  const [ready, setReady] = useState(false);
  const [attempt, retry] = useState(0);
  const start = useRef<() => void>(undefined);
  const pause = useRef<() => void>(undefined);
  // WebKit grants playback permission to the element used in the click.
  // Reuse it for subsequent browser clips. Native clips own their boundaries.
  const browserAudio = useRef<HTMLAudioElement>(null);
  const [busy, wait] = useState(false);
  const [finished, finish] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const clip = mix.clips[position.index];
  const copy = local?.ready.find((c) => c.source === clip?.source);
  const load = useRef<AbortController>(undefined);
  const source = useRef<{ key: string; file: ResolvedAudio }>(undefined);
  function unavailable(item: Copy) {
    run(false);
    load.current?.abort();
    wait(false);
    if (source.current?.key === item.source) {
      source.current.file.revoke?.();
      source.current = undefined;
    }
    setLibrary((current) =>
      current?.ready.includes(item)
        ? {
            ...current,
            failed: current.failed + 1,
            ready: current.ready.filter((c) => c.source !== item.source),
          }
        : current,
    );
  }
  useEffect(() => {
    let live = true;
    wait(false);
    window.dispatchEvent(new CustomEvent("savi:mix-audio", { detail: true }));
    void copies(episodes, owner, lang)
      .then((r) => {
        if (live) setLibrary({ ...r, episodes, revision });
      })
      .catch(() => {
        if (live) close();
      });
    return () => {
      live = false;
      load.current?.abort();
      disposePlaybackAudio(browserAudio.current);
      browserAudio.current = null;
      source.current?.file.revoke?.();
      source.current = undefined;
      window.dispatchEvent(
        new CustomEvent("savi:mix-audio", { detail: false }),
      );
    };
  }, [episodes, revision, owner, lang]);
  const latest = useRef(saved);
  function store(value: SavedMix) {
    checkMix(owner);
    latest.current = value;
    update(value);
    try {
      localStorage.setItem(key, JSON.stringify(value));
      setUnsaved(false);
    } catch {
      setUnsaved(true);
    }
  }
  async function build() {
    if (busy || !local) return;
    wait(true);
    fail("");
    run(false);
    const request = new AbortController();
    load.current = request;
    try {
      checkMix(owner);
      if (!local.ready.length) {
        fail("Download a recording with dialogue in this language first.");
        return;
      }
      const rows =
        share === "0"
          ? []
          : (
              await watchReviewRequest<{ items: WatchReviewItem[] }>(
                "?saved=true",
                "GET",
                undefined,
                request.signal,
              )
            ).items;
      if (request.signal.aborted) return;
      checkMix(owner);
      const include =
        focus === "any"
          ? undefined
          : await focusFilter(local.ready, focus, request.signal);
      if (request.signal.aborted) return;
      checkMix(owner);
      const { all, missing } = candidates(local.ready, rows, lang, include);
      const result = plan(all, Number(length) * 60000, Number(share), missing);
      if (!result.total && focus !== "any") {
        fail(`No ${focus} lines fit. Try Any material or All lines.`);
        return;
      }
      if (!result.total) throw Error();
      result.request = { minutes: length, share };
      if (focus !== "any") result.request.focus = focus;
      finish(false);
      store({ mix: result, position: zero });
    } catch {
      if (!request.signal.aborted)
        fail(
          share === "0"
            ? "No matching downloaded dialogue fits."
            : "No matching saves or sync failed. Your mix is unchanged.",
        );
    } finally {
      if (!request.signal.aborted) wait(false);
    }
  }
  const index = position.index;
  function move(to: number) {
    listening.current?.stop();
    finish(false);
    fail("");
    if (to >= mix.clips.length) {
      run(false);
      finish(true);
      // A one-clip mix keeps its index. Re-arm that clip for replay too.
      if (!index && clip && ready && audio.current && !hasNativePlayback())
        audio.current.currentTime = clip.start / 1000;
      retry((n) => n + 1);
      store({ mix, position: zero });
    } else store({ mix, position: { index: Math.max(0, to), offset: 0 } });
  }
  useEffect(() => {
    setReady(false);
    if (!clip || !copy) return;
    let current: HTMLAudioElement | null = null;
    let detach: (() => void) | undefined;
    const native = hasNativePlayback();
    const request = new AbortController();
    let ended = false;
    const active = () => !request.signal.aborted && !ended;
    const permitted = () => {
      if (!active()) return false;
      try {
        checkMix(owner);
        return true;
      } catch {
        ended = true;
        listening.current?.stop();
        run(false);
        current?.pause();
        close();
        return false;
      }
    };
    const handleError = () => {
      if (!active()) return;
      ended = true;
      listening.current?.stop();
      setReady(false);
      start.current = undefined;
      run(false);
      current?.pause();
      // A failed browser source cannot emit metadata for the next cue.
      source.current?.file.revoke?.();
      source.current = undefined;
      fail("Could not play this saved copy. Retry, skip or rebuild.");
    };
    // A retained blob URL can outlive a download or its permission.
    const recheck = async () => {
      if (!permitted()) return false;
      try {
        await verifyMixSource(copy, owner, request.signal);
        return permitted();
      } catch {
        if (permitted()) {
          ended = true;
          listening.current?.stop();
          current?.pause();
          unavailable(copy);
        }
        return false;
      }
    };
    async function play() {
      if (!clip || !copy) return;
      checkMix(owner);
      if (source.current?.key !== clip.source) {
        const file = await openMixSource(copy, owner, request.signal);
        if (!active()) {
          file.revoke?.();
          return;
        }
        source.current?.file.revoke?.();
        source.current = { key: clip.source, file };
      } else if (!(await recheck())) return;
      if (!active() || source.current?.key !== clip.source) return;
      checkMix(owner);
      const firstMs = clip.start + latest.current.position.offset;
      const url = source.current.file.url;
      const player = native
        ? createPlaybackAudio(url, {
            startMs: firstMs,
            mixStartMs: clip.start,
            endMs: clip.end,
          })
        : (browserAudio.current ??= createPlaybackAudio(url));
      const reload = !native && player.src === url && !!player.error;
      if (!native && player.src !== url) player.src = url;
      current = player;
      audio.current = player;
      const session = mixListening(player, clip, lang, () => setTimeLost(true));
      listening.current = session;
      const complete = () => {
        if (!permitted()) return;
        ended = true;
        player.pause();
        move(index + 1);
      };
      let checkingResume = false;
      const sample = (pausing: boolean) => {
        if (checkingResume || !playIntent.current || !permitted()) return;
        if (pausing) session.stop();
        else session.sample();
        const ms = Math.round(player.currentTime * 1000);
        if (ms >= clip.end) {
          complete();
          return;
        }
        const delta = Math.abs(
          ms - clip.start - latest.current.position.offset,
        );
        if (ms >= clip.start && delta >= (pausing ? 1 : 200))
          store({ mix, position: { index, offset: ms - clip.start } });
      };
      const tick = () => sample(false);
      const nativeSeek = () => {
        if (!permitted() || player.ended || checkingResume) return;
        const offset = Math.round(player.currentTime * 1000) - clip.start;
        if (offset >= 0 && offset < lengthMs(clip))
          store({ mix, position: { index, offset } });
      };
      const onEnded = () => {
        if (checkingResume || !playIntent.current) return;
        if (Math.round(player.currentTime * 1000) + 80 < clip.end)
          handleError();
        else complete();
      };
      let started = false;
      const onPause = () => {
        if (checkingResume) return;
        if (!active() || !player.paused || player.ended) return;
        started = true;
        sample(true);
        if (active()) run(false);
      };
      const onPlay = () => {
        // A lock-screen resume has already started the native player.
        // Adopt it so subsequent ticks and clip transitions are observed.
        if (!player.paused && !player.ended && permitted()) {
          started = true;
          if (!playIntent.current) void recheck();
          session.start();
          run(true);
        }
      };
      let playRequest = 0;
      const prepare = () => {
        if (!permitted()) return;
        player.currentTime =
          (clip.start + latest.current.position.offset) / 1000;
        const startPlaying = () => {
          if (!permitted()) return;
          const id = ++playRequest;
          checkingResume = started;
          run(true);
          const begin = () => {
            if (!playIntent.current || id !== playRequest || !permitted())
              return;
            // Late events from before Pause can outlive the access check.
            const cursor = clip.start + latest.current.position.offset;
            const moved = Math.round(player.currentTime * 1000) !== cursor;
            if (player.ended || (checkingResume && moved))
              player.currentTime = cursor / 1000;
            checkingResume = false;
            session.start();
            void player.play().then(
              () => {
                started = true;
              },
              () => {
                if (playIntent.current && id === playRequest) handleError();
              },
            );
          };
          // The first play uses the freshly checked source and keeps
          // WebKit's user gesture. A paused file may have been removed.
          if (!started) begin();
          else void recheck().then((valid) => valid && begin());
        };
        start.current = startPlaying;
        pause.current = () => {
          sample(true);
          checkingResume = false;
          playRequest++;
          run(false);
          player.pause();
        };
        setReady(true);
        if (playIntent.current) startPlaying();
      };
      player.addEventListener("timeupdate", tick);
      const onFocus = () => void recheck();
      window.addEventListener("focus", onFocus);
      player.addEventListener("ended", onEnded);
      if (native) player.addEventListener("play", onPlay);
      if (native) player.addEventListener("seeked", nativeSeek);
      player.addEventListener("pause", onPause);
      player.addEventListener("error", handleError);
      detach = () => {
        session.dispose();
        listening.current = undefined;
        window.removeEventListener("focus", onFocus);
        player.removeEventListener("timeupdate", tick);
        player.removeEventListener("ended", onEnded);
        if (native) player.removeEventListener("play", onPlay);
        if (native) player.removeEventListener("seeked", nativeSeek);
        player.removeEventListener("pause", onPause);
        player.removeEventListener("error", handleError);
        player.removeEventListener("loadedmetadata", prepare);
      };
      if (!reload && player.readyState >= 1) prepare();
      else {
        player.addEventListener("loadedmetadata", prepare, { once: true });
        // The native adapter waits for an explicit load or play request.
        if (native || reload) player.load();
      }
    }
    void play().catch(handleError);
    return () => {
      request.abort();
      start.current = undefined;
      pause.current = undefined;
      audio.current = null;
      detach?.();
      if (native) disposePlaybackAudio(current);
      else current?.pause();
    };
  }, [clip, copy, index, mix, owner, lang, attempt]);
  useEffect(() => {
    if (playing && !copy) run(false);
  }, [playing, copy]);
  return (
    <ReadingDialog page title="Offline mix" onClose={close}>
      <section className="coast-mix">
        <p>
          Play downloaded dialogue while this screen is open. Your mix and
          position are saved on this device by default.
        </p>
        <ChoiceGroup
          kind="filter"
          label="Target length"
          disabled={busy}
          value={length}
          onChange={minutes}
          options={mixMinutes.map((value) => ({
            value,
            label: value + " min",
          }))}
        />
        <ChoiceGroup
          kind="filter"
          label="Material"
          className="mix-material"
          disabled={busy}
          value={focus}
          onChange={setFocus}
          options={[
            { value: "any", label: "Any material" },
            { value: "recent", label: "Recent" },
            { value: "difficult", label: "Difficult" },
            { value: "familiar", label: "Familiar" },
          ]}
        />
        {focus !== "any" && focus !== mix.request?.focus && (
          <small>{focusHelp[focus]}</small>
        )}
        <ChoiceGroup
          kind="filter"
          label="Saved portion"
          disabled={busy}
          value={share}
          onChange={portion}
          options={[
            { value: "0", label: "All lines" },
            { value: "0.5", label: "Half saved" },
            { value: "1", label: "Saved only" },
          ]}
        />
        {share !== "0" && (
          <small>
            Building with Saved requires a connection to check your bookmarks.
            Playback is offline.
          </small>
        )}
        <button
          className="coast-sheet-row"
          disabled={!local || busy || playing}
          onClick={() => void build()}
        >
          {busy ? "Checking…" : clip ? "Replace mix" : "Build mix"}
        </button>
        {local && local.failed > 0 && (
          <p>{local.failed} unavailable downloads excluded.</p>
        )}
        {error && <p role="alert">{error}</p>}
        {timeLost && (
          <p role="alert">Some listening time could not be saved.</p>
        )}
        {unsaved && (
          <p role="alert">No room to store this mix. Keep this window open.</p>
        )}
        {local && clip && (
          <>
            <MixDuration mix={mix} />
            {mix.missing > 0 && (
              <p>
                {mix.missing} saved lines had no unique timed match on this
                device.
              </p>
            )}
            {finished && <p role="status">Mix complete</p>}
            <p>
              {index + 1} of {mix.clips.length} ·{" "}
              {copy?.ep.title ??
                "Recording unavailable or changed. Download it again or skip."}
            </p>
            {copy && (
              <MixScene
                key={JSON.stringify([index, clip.source, clip.start, clip.end])}
                copy={copy}
                clip={clip}
                owner={owner}
                unavailable={unavailable}
              />
            )}
            <label>
              Clip position · {time(position.offset)} / {time(lengthMs(clip))}
              <input
                type="range"
                aria-label="Clip position"
                min={0}
                max={lengthMs(clip) - 1}
                step={1}
                value={position.offset}
                disabled={!copy}
                onChange={(e) => {
                  const offset = e.currentTarget.valueAsNumber;
                  store({ mix, position: { index, offset } });
                  if (ready) listening.current?.seek(clip.start + offset);
                }}
              />
            </label>
            <div className="mix-controls">
              <button disabled={busy || !index} onClick={() => move(index - 1)}>
                Back
              </button>
              <button
                disabled={busy || (!playing && !ready && (!copy || !error))}
                onClick={() => {
                  finish(false);
                  fail("");
                  if (playing) {
                    if (pause.current) pause.current();
                    else run(false);
                  } else if (ready) start.current?.();
                  else retry((n) => n + 1);
                }}
              >
                {playing ? "Pause mix" : !ready && error ? "Retry" : "Play mix"}
              </button>
              <button disabled={busy} onClick={() => move(index + 1)}>
                Skip
              </button>
            </div>
          </>
        )}
        {local && (
          <MixTransfer
            owner={owner}
            lang={lang}
            ready={local.ready}
            saved={saved}
            disabled={playing || busy}
            apply={(value) => {
              store(value);
              minutes(value.mix.request?.minutes ?? "5");
              portion(value.mix.request?.share ?? "0");
              setFocus(value.mix.request?.focus ?? "any");
              finish(false);
              fail("");
            }}
          />
        )}
      </section>
    </ReadingDialog>
  );
}
