import { materializeAudio } from "./materializeAudio";
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type {
  AudioOptions,
  PlaybackMediaInfo,
} from "../../../packages/ui/src/lib/playbackElement";
type State = {
  id: string;
  episodeId?: string;
  position: number;
  duration: number;
  playing: boolean;
  ended: boolean;
  ready: boolean;
  resumePositionMs?: number;
  error?: string;
  heardTracking?: boolean;
};
interface Player {
  load(options: {
    id: string;
    url: string;
    startMs: number;
    endMs?: number;
    owner?: string;
    episodeId?: string;
  }): Promise<void>;
  checkpoint(options: {
    owner: string;
    episodeId: string;
  }): Promise<{ found: boolean; positionMs: number }>;
  info(options: PlaybackMediaInfo & { id: string }): Promise<void>;
  queue(
    options: PlaybackMediaInfo & { id: string; url: string },
  ): Promise<State | void>;
  play(options: { id: string }): Promise<void>;
  pause(options: { id: string }): Promise<void>;
  seek(options: { id: string; position: number }): Promise<void>;
  rate(options: { id: string; value: number }): Promise<void>;
  stop(options: { id: string; keepService?: boolean }): Promise<void>;
  stopCurrent(): Promise<void>;
  boundary(options: { id: string; endMs: number }): Promise<void>;
  sleep(options: { id: string; deadline: number }): Promise<void>;
  status(options: { id: string }): Promise<State>;
  addListener(
    event: "state",
    cb: (state: State) => void,
  ): Promise<PluginListenerHandle>;
}
const player = registerPlugin<Player>("SaviPlayback");
// The episode player can leave the transcript page while Android's foreground
// service keeps speaking. Hold its bridge object here so a later visit to the
// same (or another) player can adopt it instead of tearing the service down.
function playbackAbort(message = "Playback was cancelled") {
  return new DOMException(message, "AbortError");
}

let retainedEpisodeAudio: NativeAudio | null = null;
let suspendedEpisode: {
  audio: NativeAudio;
  id: string;
  positionMs: number;
} | null = null;
const transientAudios = new Set<NativeAudio>();

function acquireTransient(audio: NativeAudio): Promise<void> {
  transientAudios.add(audio);
  if (suspendedEpisode || !retainedEpisodeAudio?.src) return Promise.resolve();
  const episode = retainedEpisodeAudio;
  suspendedEpisode = {
    audio: episode,
    id: episode.id,
    positionMs: Math.max(0, episode.currentTime * 1000),
  };
  return episode.suspendForTransient();
}

function releaseTransient(audio: NativeAudio): void {
  transientAudios.delete(audio);
  if (transientAudios.size || !suspendedEpisode) return;
  const suspended = suspendedEpisode;
  suspendedEpisode = null;
  // A new source can reuse the same retained instance during async teardown.
  if (
    retainedEpisodeAudio === suspended.audio &&
    suspended.audio.id === suspended.id
  )
    suspended.audio.restoreAfterTransient(suspended.positionMs);
}
/** Minimal HTMLAudioElement interface used by the shared player. Native engines
 * own position, clipping, focus/interruption and background playback. */
class NativeAudio extends EventTarget {
  id = crypto.randomUUID();
  src: string;
  private options: AudioOptions;
  private mediaInfo: PlaybackMediaInfo | null = null;
  private heardTracking = false;
  private heardEpisodeId: string | undefined;
  ownsHeard() {
    return (
      this.heardTracking &&
      !!this.heardEpisodeId &&
      this.heardEpisodeId ===
        (this.options.resumeEpisodeId ?? this.mediaInfo?.episodeId)
    );
  }
  private acceptedGeneration = -1;
  private currentInfo() {
    const episode = this.options.resumeEpisodeId;
    if (episode && this.mediaInfo?.episodeId !== episode) return;
    return this.mediaInfo;
  }
  setMediaInfo(info: PlaybackMediaInfo) {
    this.mediaInfo = info;
    if (this.acceptedGeneration !== this.generation || !this.currentInfo())
      return;
    void player.info({ id: this.id, ...info }).catch(() => {});
  }
  private position = 0;
  private loadedCheckpointMs: number | null = null;
  private speed = 1;
  private boundary: number | undefined;
  private sleepDeadline: number | null = null;
  duration = 0;
  paused = true;
  ended = false;
  private lastNativeEnded = false;
  private stateRevision = 0;
  readyState = 0;
  error: { code: number; message: string } | null = null;
  diagnostic = "";
  private everPlayed = false;
  private listener: Promise<PluginListenerHandle>;
  private generation = 0;
  private disposed = false;
  private loading = Promise.resolve();
  private readiness = Promise.resolve();
  private lastSeek = Promise.resolve();
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private playIntent = 0;
  private queueIntent = 0;
  private queued: {
    src: string;
    source: { url: string; dispose(): Promise<void> };
    info: PlaybackMediaInfo;
  } | null = null;
  constructor(
    src: string,
    options: AudioOptions = {},
    private activation: Promise<void> = Promise.resolve(),
  ) {
    super();
    this.src = src;
    this.options = options;
    this.boundary = options.endMs;
    this.listener = player.addListener("state", (s) => this.update(s));
  }
  setResumeIdentity(owner?: string, episodeId?: string) {
    const changed =
      this.options.resumeOwner !== owner ||
      this.options.resumeEpisodeId !== episodeId;
    if (this.options.resumeOwner !== owner) this.sleepDeadline = null;
    if (changed && suspendedEpisode?.audio === this) suspendedEpisode = null;
    this.options.resumeOwner = owner;
    this.options.resumeEpisodeId = episodeId;
    // A retained player can outlive an auth-tree remount. Even if two accounts
    // reference the same recording URL, the next NativeElement source effect
    // must reload it under the new account's checkpoint namespace.
    if (changed && this.generation > 0) {
      this.acceptedGeneration = -1;
      this.src = "";
      this.heardTracking = false;
    }
  }
  resumeCheckpointMs() {
    return this.loadedCheckpointMs;
  }
  get currentTime() {
    return this.position;
  }
  set currentTime(value: number) {
    this.stateRevision++;
    this.position = value;
    this.ended = false;
    this.lastSeek = player.seek({ id: this.id, position: value });
    void this.lastSeek.catch(() => {});
  }
  get playbackRate() {
    return this.speed;
  }
  set playbackRate(value: number) {
    this.speed = value;
    void player.rate({ id: this.id, value }).catch(() => {});
  }
  get played() {
    return {
      length: this.everPlayed ? 1 : 0,
      start: () => 0,
      end: () => this.position,
    } as TimeRanges;
  }
  private update(s: State) {
    if (s.id !== this.id) return;
    const active = this.options.resumeEpisodeId ?? this.mediaInfo?.episodeId;
    if (
      active &&
      s.episodeId &&
      s.episodeId !== active &&
      s.episodeId !== this.queued?.info.episodeId
    )
      return;
    this.stateRevision++;
    this.heardTracking = s.heardTracking === true;
    this.heardEpisodeId = s.episodeId;
    if (s.resumePositionMs !== undefined)
      this.loadedCheckpointMs = s.resumePositionMs;
    let adoptedTrack = false;
    if (
      s.episodeId &&
      this.queued?.info.episodeId === s.episodeId &&
      this.mediaInfo?.episodeId !== s.episodeId
    ) {
      const previous = this.materialized;
      this.src = this.queued.src;
      this.materialized = this.queued.source;
      this.mediaInfo = this.queued.info;
      // The successor already belongs to this account and is owned by native
      // playback. The keyed React view must adopt it, not invalidate/reload it.
      if (suspendedEpisode?.audio === this) suspendedEpisode = null;
      this.options.resumeEpisodeId = s.episodeId;
      this.loadedCheckpointMs = null;
      this.queued = null;
      this.queueIntent++;
      void previous?.dispose();
      adoptedTrack = true;
    }
    if (
      !adoptedTrack &&
      s.ended &&
      this.lastNativeEnded &&
      !this.ended &&
      !s.error
    )
      return;
    const previousPosition = this.position;
    const wasReady = this.readyState > 0;
    const wasPaused = this.paused;
    const wasEnded = this.lastNativeEnded && !adoptedTrack;
    this.lastNativeEnded = s.ended;
    this.position = s.position;
    this.duration = s.duration;
    this.paused = !s.playing;
    this.ended = s.ended;
    this.readyState = s.ready ? 4 : 0;
    // A trackchange listener represents the newly adopted source. Publish it
    // only after its native clock/duration/play state have been copied so the
    // React handoff cannot observe the completed episode's final timestamp.
    if (adoptedTrack) this.dispatchEvent(new Event("trackchange"));
    if (s.error) {
      this.diagnostic = s.error;
      this.rejectReady?.(new Error(s.error));
      this.error = { code: 3, message: s.error };
      this.dispatchEvent(new Event("error"));
      return;
    }
    if (!wasReady && s.ready) {
      this.resolveReady?.();
      this.dispatchEvent(new Event("loadedmetadata"));
    }
    if (wasPaused && s.playing) {
      this.everPlayed = true;
      this.dispatchEvent(new Event("play"));
      this.dispatchEvent(new Event("playing"));
    }
    if (!wasPaused && !s.playing) this.dispatchEvent(new Event("pause"));
    // Native pause/status acknowledgements can repeat the same clock.
    // Re-emitting timeupdate made clip-boundary consumers pause again,
    // producing an unbounded pause -> state -> timeupdate feedback loop.
    if (this.position !== previousPosition || adoptedTrack)
      this.dispatchEvent(new Event("timeupdate"));
    // A single status read can cover two endings. The retiring view owns
    // trackchange, and the next view will see its own EOF on adoption.
    if (!adoptedTrack && s.ended && !wasEnded)
      this.dispatchEvent(new Event("ended"));
  }
  /** Pull the foreground service's state when a retained player gets a new
   * React view.  Events are lossy across a WebView remount, so this makes the
   * central control reflect the audio that is actually audible right now. */
  async refresh() {
    if (!this.src || this.disposed) return;
    const episode = this.options.resumeEpisodeId;
    const generation = this.generation;
    const revision = this.stateRevision;
    const state = await player
      .status({ id: this.id })
      .catch((error) =>
        error?.code === "PLAYER_UNAVAILABLE" ? null : undefined,
      );
    if (
      generation !== this.generation ||
      revision !== this.stateRevision ||
      episode !== this.options.resumeEpisodeId
    )
      return;
    if (state) this.update(state);
    else if (state === null && !this.paused) {
      // Keep the last position for recovery on the next explicit play.
      this.paused = true;
      this.dispatchEvent(new Event("pause"));
    }
  }
  private materialized: { dispose(): Promise<void> } | null = null;
  load(resumeMs?: number, preserveQueue = false) {
    if (this.disposed) return;
    this.lastSeek = Promise.resolve();
    const gen = ++this.generation;
    const episode = this.options.resumeEpisodeId;
    const owner = this.options.resumeOwner;
    const current = () =>
      gen === this.generation &&
      episode === this.options.resumeEpisodeId &&
      owner === this.options.resumeOwner;
    this.playIntent++;
    this.queueIntent++;
    const oldQueued = preserveQueue ? null : this.queued;
    if (!preserveQueue) this.queued = null;
    void oldQueued?.source.dispose();
    this.rejectReady?.(playbackAbort("Playback source changed"));
    this.readiness = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    void this.readiness.catch(() => {});
    const oldFile = this.materialized;
    this.materialized = null;
    if (!this.src) {
      void player.stop({ id: this.id });
      this.rejectReady?.(new Error("No recording selected"));
      void oldFile?.dispose();
      return;
    }
    this.id = crypto.randomUUID();
    this.ended = false;
    this.lastNativeEnded = false;
    this.readyState = 0;
    this.error = null;
    this.loadedCheckpointMs = null;
    this.loading = this.listener
      .then(async () => {
        await this.activation;
        this.activation = Promise.resolve();
        if (!current()) return;
        let initialMs = resumeMs ?? this.options.startMs ?? 0;
        if (
          resumeMs === undefined &&
          this.options.resumeOwner &&
          this.options.resumeEpisodeId
        ) {
          try {
            const saved = await player.checkpoint({
              owner: this.options.resumeOwner,
              episodeId: this.options.resumeEpisodeId,
            });
            if (!current()) return;
            if (saved.found && Number.isFinite(saved.positionMs)) {
              this.loadedCheckpointMs = Math.max(0, saved.positionMs);
              initialMs = this.loadedCheckpointMs;
            }
          } catch {
            // Older/native-unavailable builds fall back to the WebView store.
          }
        }
        const source = await materializeAudio(this.src, () => current());
        if (!current()) {
          await source.dispose();
          return;
        }
        this.materialized = source;
        const id = this.id;
        await player.load({
          id,
          url: source.url,
          startMs: initialMs,
          endMs: this.boundary,
          ...(this.options.resumeOwner
            ? { owner: this.options.resumeOwner }
            : {}),
          ...(this.options.resumeEpisodeId
            ? { episodeId: this.options.resumeEpisodeId }
            : {}),
        });
        // Loading a new id already releases the service's previous ExoPlayer.
        // Do not stop the foreground service first: stopSelf() races the next
        // load and can destroy the freshly-created player between episodes.
        // Keep the old materialized file alive until native playback has let
        // it go, then reclaim it after the replacement is accepted.
        await oldFile?.dispose();
        if (!current()) {
          if (this.disposed) await player.stop({ id }).catch(() => {});
          return;
        }
        this.acceptedGeneration = gen;
        const info = this.currentInfo();
        if (info) await player.info({ id, ...info });
        if (!current()) return;
        if (preserveQueue && this.clearing) await this.clearing;
        if (!current()) return;
        if (preserveQueue && this.queued)
          await player.queue({
            id: this.id,
            url: this.queued.source.url,
            ...this.queued.info,
          });
        if (!current()) return;
        await player.rate({ id, value: this.speed });
        if (current() && this.sleepDeadline !== null) {
          if (this.sleepDeadline <= Date.now()) this.sleepDeadline = null;
          else await player.sleep({ id, deadline: this.sleepDeadline });
        }
      })
      .catch((error) => {
        if (current()) {
          this.diagnostic =
            (error as { message?: string })?.message ?? String(error);
          this.error = { code: 3, message: "Recording could not load" };
          this.rejectReady?.(new Error(this.error.message));
          this.dispatchEvent(new Event("error"));
        }
      });
  }
  async play() {
    return this.playNative(true);
  }
  async prepareClipSeek(seek: () => void, allowRecovery = true): Promise<void> {
    if (this.disposed) throw playbackAbort("Playback was closed");
    if (!this.generation) this.load();
    const id = this.id;
    const intent = this.playIntent;
    const check = () => {
      if (this.id !== id || this.disposed || this.playIntent !== intent)
        throw playbackAbort();
    };
    await this.loading;
    await this.readiness;
    check();
    // Restore-on-open and earlier pause snapshots must finish before the
    // controller arms a boundary against the newly selected position.
    seek();
    try {
      await this.lastSeek;
      const state = await player.status({ id });
      check();
      this.update(state);
    } catch (error) {
      check();
      if (
        !allowRecovery ||
        (error as { code?: string })?.code !== "PLAYER_UNAVAILABLE"
      )
        throw error;
      // Another screen may have replaced the retained episode player.
      // This explicit replay owns the service again at the selected line.
      this.load(this.currentTime * 1000, true);
      await this.prepareClipSeek(seek, false);
    }
  }
  private async playNative(allowRecovery: boolean): Promise<void> {
    if (this.disposed) throw playbackAbort("Playback was closed");
    if (this.generation === 0 && this.src) this.load();
    const generation = this.generation,
      intent = this.playIntent;
    const ready = this.readiness;
    await this.loading;
    if (generation !== this.generation || intent !== this.playIntent)
      throw playbackAbort();
    if (this.error) throw Error(this.error.message);
    await ready;
    try {
      const seek = this.lastSeek;
      try {
        await seek;
      } finally {
        if (this.lastSeek === seek) this.lastSeek = Promise.resolve();
      }
      if (generation !== this.generation || intent !== this.playIntent)
        throw playbackAbort();
      // A staged episode belongs to the service. Rewinding here erases its
      // EOF before Play can consume the successor. Clips still replay in place.
      if (this.ended && !this.queued && !this.currentInfo()?.hasSuccessor) {
        await player.seek({
          id: this.id,
          position: (this.options.startMs ?? 0) / 1000,
        });
        if (generation !== this.generation || intent !== this.playIntent)
          throw playbackAbort();
        this.ended = false;
      }
      await player.play({ id: this.id });
    } catch (error) {
      // Android may retire a paused service while the WebView stays alive.
      // Reload only on an explicit missing-service response, and preserve the
      // saved position, metadata, speed and any still-active sleep deadline.
      if (
        !allowRecovery ||
        (error as { code?: string })?.code !== "PLAYER_UNAVAILABLE"
      )
        throw error;
      if (generation !== this.generation || intent !== this.playIntent)
        throw playbackAbort();
      this.load(this.currentTime * 1000, true);
      await this.playNative(false);
    }
  }
  private clearing?: Promise<void>;
  clearNext(): Promise<void> {
    this.queueIntent++;
    if (this.clearing) return this.clearing;
    const previous = this.queued;
    if (!previous) return Promise.resolve();
    const id = this.id;
    this.clearing = player
      .queue({
        id,
        url: "",
        title: "",
        lineStartsMs: [],
        episodeId: previous.info.episodeId,
      })
      .then(async (state) => {
        if (this.queued !== previous) return;
        // The service may already own this recording, ahead of its event.
        if (
          id === this.id &&
          state &&
          state.episodeId === previous.info.episodeId
        ) {
          this.update(state);
          return;
        }
        this.queued = null;
        await previous.source.dispose();
      })
      .finally(() => {
        this.clearing = undefined;
      });
    return this.clearing;
  }
  async queueNext(src: string, info: PlaybackMediaInfo): Promise<void> {
    const intent = ++this.queueIntent;
    const generation = this.generation;
    const id = this.id;
    if (this.clearing) await this.clearing;
    // The PlayerView can resolve its successor almost immediately from cache.
    // Do not race that queue call ahead of the current source's native load.
    await this.loading;
    if (intent !== this.queueIntent || generation !== this.generation) return;
    const source = await materializeAudio(
      src,
      () => intent === this.queueIntent && generation === this.generation,
    );
    if (intent !== this.queueIntent || generation !== this.generation) {
      await source.dispose();
      return;
    }
    const previous = this.queued;
    this.queued = { src, source, info };
    try {
      await player.queue({ id, url: source.url, ...info });
      await previous?.source.dispose();
    } catch (error) {
      if (this.queued?.source === source) this.queued = previous;
      await source.dispose();
      throw error;
    }
  }
  dispose(stopped?: Promise<void>) {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.playIntent++;
    this.queueIntent++;
    this.rejectReady?.(playbackAbort("Playback was closed"));
    const file = this.materialized;
    this.materialized = null;
    const queued = this.queued;
    this.queued = null;
    void (
      stopped ??
      player.stop({
        id: this.id,
        ...(!this.options.keepAlive ? { keepService: true } : {}),
      })
    )
      .then(async () => {
        await file?.dispose();
        await queued?.source.dispose();
      })
      .catch(() => {})
      .finally(() => releaseTransient(this));
    void this.listener.then((h) => h.remove());
    if (retainedEpisodeAudio === this) {
      retainedEpisodeAudio = null;
      if (suspendedEpisode?.audio === this) suspendedEpisode = null;
    }
  }
  suspendForTransient(): Promise<void> {
    this.playIntent++;
    return player.pause({ id: this.id }).catch(() => {});
  }
  restoreAfterTransient(positionMs: number) {
    if (!this.src) return;
    this.load(positionMs, true);
  }
  setPlaybackBoundary(endMs: number | null) {
    this.boundary = endMs ?? undefined;
    void player.boundary({ id: this.id, endMs: endMs ?? -1 }).catch(() => {});
  }
  setSleepDeadline(epochMs: number | null) {
    this.sleepDeadline = epochMs;
    void player.sleep({ id: this.id, deadline: epochMs ?? -1 }).catch(() => {});
  }
  retainedSleepDeadline(): number | null | undefined {
    return this.options.keepAlive ? this.sleepDeadline : undefined;
  }
  pause() {
    this.playIntent++;
    this.stateRevision++;
    if (!this.paused) {
      this.paused = true;
      this.dispatchEvent(new Event("pause"));
    }
    void player.pause({ id: this.id }).catch(() => this.refresh());
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  setAttribute() {
    /* no webview media attributes needed */
  }
}
export function releaseEpisodeAudio() {
  retainedEpisodeAudio?.dispose();
}

export function stopAccountPlayback() {
  suspendedEpisode = null;
  const stopped = player.stopCurrent();
  retainedEpisodeAudio?.dispose(stopped);
  for (const audio of transientAudios) audio.dispose(stopped);
  void stopped.catch(() => {});
}

export function nativeAudio(
  src: string,
  options?: AudioOptions,
): HTMLAudioElement {
  if (options?.keepAlive && retainedEpisodeAudio) {
    return retainedEpisodeAudio as unknown as HTMLAudioElement;
  }
  let resolveActivation!: (value?: void | PromiseLike<void>) => void;
  const activation = options?.keepAlive
    ? Promise.resolve()
    : new Promise<void>((resolve) => (resolveActivation = resolve));
  const audio = new NativeAudio(src, options, activation);
  if (options?.keepAlive) retainedEpisodeAudio = audio;
  else void acquireTransient(audio).then(() => resolveActivation());
  return audio as unknown as HTMLAudioElement;
}
