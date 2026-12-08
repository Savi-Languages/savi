import { materializeAudio } from "./materializeAudio";
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type {
  AudioOptions,
  PlaybackMediaInfo,
} from "../../../packages/ui/src/lib/playbackElement";
type State = {
  id: string;
  position: number;
  duration: number;
  playing: boolean;
  ended: boolean;
  ready: boolean;
  error?: string;
};
interface Player {
  load(options: {
    id: string;
    url: string;
    startMs: number;
    endMs?: number;
  }): Promise<void>;
  info(options: PlaybackMediaInfo & { id: string }): Promise<void>;
  play(options: { id: string }): Promise<void>;
  pause(options: { id: string }): Promise<void>;
  seek(options: { id: string; position: number }): Promise<void>;
  rate(options: { id: string; value: number }): Promise<void>;
  stop(options: { id: string }): Promise<void>;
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
let retainedEpisodeAudio: NativeAudio | null = null;
function playbackAbort(message = "Playback was cancelled") {
  return new DOMException(message, "AbortError");
}

/** Minimal HTMLAudioElement interface used by the shared player. Native engines
 * own position, clipping, focus/interruption and background playback. */
class NativeAudio extends EventTarget {
  id = crypto.randomUUID();
  src: string;
  private options: AudioOptions;
  private mediaInfo: PlaybackMediaInfo | null = null;
  setMediaInfo(info: PlaybackMediaInfo) {
    this.mediaInfo = info;
    void player.info({ id: this.id, ...info }).catch(() => {});
  }
  private position = 0;
  private speed = 1;
  private boundary: number | undefined;
  private sleepDeadline: number | null = null;
  duration = 0;
  paused = true;
  ended = false;
  private lastNativeEnded = false;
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
  constructor(src: string, options: AudioOptions = {}) {
    super();
    this.src = src;
    this.options = options;
    this.boundary = options.endMs;
    this.listener = player.addListener("state", (s) => this.update(s));
  }
  get currentTime() {
    return this.position;
  }
  set currentTime(value: number) {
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
    // Android can publish the same clip end for both pause and timer events.
    // A listener may already have sought to the next clip between them.
    if (s.ended && this.lastNativeEnded && !this.ended && !s.error) return;
    const wasReady = this.readyState > 0;
    const wasPaused = this.paused;
    const wasEnded = this.lastNativeEnded;
    this.lastNativeEnded = s.ended;
    this.position = s.position;
    this.duration = s.duration;
    this.paused = !s.playing;
    this.ended = s.ended;
    this.readyState = s.ready ? 4 : 0;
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
    this.dispatchEvent(new Event("timeupdate"));
    if (s.ended && !wasEnded) this.dispatchEvent(new Event("ended"));
  }
  /** Pull the foreground service's state when a retained player gets a new
   * React view.  Events are lossy across a WebView remount, so this makes the
   * central control reflect the audio that is actually audible right now. */
  async refresh() {
    if (!this.src) return;
    const id = this.id;
    const generation = this.generation;
    try {
      const state = await player.status({ id });
      if (generation === this.generation) this.update(state);
    } catch (error) {
      if (generation !== this.generation) return;
      // A status query never starts playback. If Android retired the
      // service, the next explicit Play can recover at the saved position.
      if ((error as { code?: string })?.code === "PLAYER_UNAVAILABLE") {
        if (!this.paused) {
          this.paused = true;
          this.dispatchEvent(new Event("pause"));
        }
      } else {
        this.diagnostic =
          error instanceof Error ? error.message : String(error);
      }
    }
  }
  private materialized: { dispose(): Promise<void> } | null = null;
  load(resumeMs?: number) {
    if (this.disposed) return;
    const gen = ++this.generation;
    this.playIntent++;
    this.rejectReady?.(playbackAbort("Playback source changed"));
    this.readiness = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    void this.readiness.catch(() => {});
    const oldId = this.id,
      oldFile = this.materialized;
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
    this.loading = this.listener
      .then(async () => {
        if (gen !== this.generation) return;
        await player.stop({ id: oldId });
        await oldFile?.dispose();
        const source = await materializeAudio(
          this.src,
          () => gen === this.generation,
        );
        if (gen !== this.generation) {
          await source.dispose();
          return;
        }
        this.materialized = source;
        const id = this.id;
        await player.load({
          id,
          url: source.url,
          startMs: resumeMs ?? this.options.startMs ?? 0,
          endMs: this.boundary,
        });
        if (gen !== this.generation) {
          await player.stop({ id });
          return;
        }
        if (this.mediaInfo) await player.info({ id, ...this.mediaInfo });
        await player.rate({ id, value: this.speed });
        if (this.sleepDeadline !== null)
          await player.sleep({ id, deadline: this.sleepDeadline });
      })
      .catch((error) => {
        if (gen === this.generation) {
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
    await this.lastSeek;
    try {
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
      this.load(this.currentTime * 1000);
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
    if (generation !== this.generation || intent !== this.playIntent)
      throw playbackAbort();
    if (this.ended) {
      await player.seek({
        id: this.id,
        position: (this.options.startMs ?? 0) / 1000,
      });
      if (generation !== this.generation || intent !== this.playIntent)
        throw playbackAbort();
      this.ended = false;
    }
    try {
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
      this.load(this.currentTime * 1000);
      await this.playNative(false);
    }
  }
  dispose(stopped = player.stop({ id: this.id })) {
    this.disposed = true;
    this.generation++;
    this.playIntent++;
    this.rejectReady?.(playbackAbort("Playback was closed"));
    const file = this.materialized;
    this.materialized = null;
    void stopped.then(() => file?.dispose()).catch((error) => {});
    void this.listener.then((h) => h.remove());
    if (retainedEpisodeAudio === this) retainedEpisodeAudio = null;
  }
  setPlaybackBoundary(endMs: number | null) {
    this.boundary = endMs ?? undefined;
    void player.boundary({ id: this.id, endMs: endMs ?? -1 }).catch(() => {});
  }
  setSleepDeadline(epochMs: number | null) {
    this.sleepDeadline = epochMs;
    void player.sleep({ id: this.id, deadline: epochMs ?? -1 }).catch(() => {});
  }
  pause() {
    this.playIntent++;
    void player.pause({ id: this.id }).catch(() => {});
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  setAttribute() {
    /* no webview media attributes needed */
  }
}
/** The operating system can keep playing after the WebView that opened the
 * episode has been recreated. End that session when the account closes. */
export function stopAccountPlayback() {
  const stopped = player.stopCurrent();
  if (retainedEpisodeAudio) retainedEpisodeAudio.dispose(stopped);
  else void stopped.catch(() => {});
}

export function nativeAudio(
  src: string,
  options?: AudioOptions,
): HTMLAudioElement {
  if (options?.keepAlive && retainedEpisodeAudio) {
    return retainedEpisodeAudio as unknown as HTMLAudioElement;
  }
  const audio = new NativeAudio(src, options);
  if (options?.keepAlive) retainedEpisodeAudio = audio;
  return audio as unknown as HTMLAudioElement;
}
