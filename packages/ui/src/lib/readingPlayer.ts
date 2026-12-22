import { activeReadingIndex, type ReadingSentence } from "./reading";
export interface ReadingPlayback {
  timeMs: number;
  durationMs: number;
  playing: boolean;
  active: number;
  rate: number;
  intensive: boolean;
  waiting: boolean;
  sleepUntil: number | null;
  error: string;
}
/** Owns one reader audio element. No review, knowledge or exposure writes. */
type ReaderAudio = HTMLAudioElement & {
  setPlaybackBoundary?: (ms: number | null) => void;
  setSleepDeadline?: (ms: number | null) => void;
};
export class ReadingPlayer {
  private listeners = new Set<() => void>();
  private state: ReadingPlayback = {
    timeMs: 0,
    durationMs: 0,
    playing: false,
    active: -1,
    rate: 1,
    intensive: false,
    waiting: false,
    sleepUntil: null,
    error: "",
  };
  private timer: ReturnType<typeof setInterval>;
  private stopAt: number | null = null;
  private stoppedAtBoundary = false;
  private seekingFromEnd = false;
  private blobEndMs: number | null = null;
  private resumeAfterSeek?: (resume: boolean) => void;
  /** A native pause event can arrive after a backward seek was requested. Do
   * not interpret that stale pre-seek position as the new boundary ending
   * until native playback confirms it started near the requested position. */
  private awaitingBoundarySeekMs: number | null = null;
  private waitingAfter = -1;
  private restoreRate: number | null = null;
  private release: (() => void) | undefined;
  private handlers: [string, EventListener][] = [];
  private readonly catalogDurationMs: number;
  constructor(
    readonly audio: ReaderAudio,
    readonly sentences: ReadingSentence[],
    private hold: () => () => void = () => () => {},
    private onEpisodeEnded?: () => void,
  ) {
    this.catalogDurationMs = sentences.reduce(
      (duration, sentence) => Math.max(duration, sentence.endMs ?? 0),
      0,
    );
    this.state.durationMs = this.catalogDurationMs;
    audio.preservesPitch = true;
    const listen = (name: string, fn: () => void) => {
      audio.addEventListener(name, fn);
      this.handlers.push([name, fn]);
    };
    listen("seeked", () => {
      if (audio.seeking) return;
      this.seekingFromEnd = false;
      // A background tab can deliver seeked before its overdue timer tick.
      if (this.resumeAfterSeek && this.state.sleepUntil !== null) this.tick();
      this.resumeAfterSeek?.(true);
    });
    for (const event of ["abort", "emptied", "error"]) {
      listen(event, () => {
        this.seekingFromEnd = false;
        this.blobEndMs = null;
        this.resumeAfterSeek?.(false);
      });
    }
    listen("playing", () => {
      this.release ??= this.hold();
      this.update({ error: "" });
      this.tick(true);
    });
    listen("pause", () => {
      this.release?.();
      this.release = undefined;
      this.tick(true);
    });
    listen("ended", () => {
      // Native sentence boundaries can surface as `ended`; those still have a
      // stop boundary armed and must never advance the episode.
      const stoppedAtBoundary = this.stopAt !== null || this.stoppedAtBoundary;
      this.release?.();
      this.release = undefined;
      this.restore();
      this.tick(true);
      if (!stoppedAtBoundary && this.audio.ended) this.onEpisodeEnded?.();
    });
    listen("timeupdate", () => this.tick(true));
    listen("loadedmetadata", () => this.tick(true));
    listen("error", () => {
      this.release?.();
      this.release = undefined;
      this.restore();
      this.update({
        playing: false,
        error:
          "This audio could not play. Choose a supported audio file to replace it.",
      });
    });
    this.timer = setInterval(() => this.tick(), 50);
  }
  snapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private update(patch: Partial<ReadingPlayback>) {
    const next = { ...this.state, ...patch };
    if (
      Object.keys(next).every(
        (k) =>
          next[k as keyof ReadingPlayback] ===
          this.state[k as keyof ReadingPlayback],
      )
    )
      return;
    this.state = next;
    for (const fn of this.listeners) fn();
  }
  private restore() {
    if (this.restoreRate !== null) {
      this.audio.playbackRate = this.restoreRate;
      this.restoreRate = null;
    }
  }
  private positionMs() {
    return this.blobEndMs ?? this.audio.currentTime * 1000;
  }
  private setPosition(ms: number) {
    const { duration, currentSrc } = this.audio;
    // Seeking a blob to its exact duration makes WebKit request a byte range
    // starting at the file size. Keep the last sample playable while exposing
    // the requested end position to the slider, resume and rewind controls.
    const end = Math.round(duration * 1000);
    this.blobEndMs = currentSrc?.startsWith("blob:") &&
      Number.isFinite(end) && end > 0 && ms >= end ? end : null;
    this.audio.currentTime = this.blobEndMs === null
      ? ms / 1000
      : Math.max(0, duration - 0.01);
  }
  private armIntensive() {
    if (!this.state.intensive) return;
    this.awaitingBoundarySeekMs = null;
    const time = this.positionMs();
    const i = activeReadingIndex(this.sentences, time);
    const next =
      i >= 0
        ? i
        : this.sentences.findIndex(
            (s) => s.startMs !== undefined && s.startMs >= time,
          );
    if (next >= 0) {
      this.stopAt = this.sentences[next].endMs!;
      this.waitingAfter = next;
    } else this.stopAt = null;
    this.audio.setPlaybackBoundary?.(this.stopAt);
  }
  tick = (observedMediaState = false) => {
    if (this.state.sleepUntil !== null && Date.now() >= this.state.sleepUntil) {
      this.resumeAfterSeek?.(false);
      this.update({ sleepUntil: null });
      this.audio.pause();
      this.restore();
    }
    const time = this.positionMs();
    if (
      this.awaitingBoundarySeekMs !== null &&
      observedMediaState &&
      !this.audio.paused &&
      !this.audio.ended &&
      time >= Math.max(0, this.awaitingBoundarySeekMs - 100) &&
      time <= this.awaitingBoundarySeekMs + 1000
    )
      this.awaitingBoundarySeekMs = null;
    if (
      this.stopAt !== null &&
      this.awaitingBoundarySeekMs === null &&
      time >= this.stopAt
    ) {
      const stop = this.stopAt;
      // Native audio reports timeupdate before ended. Retain why playback
      // stopped after consuming the boundary, including repeated snapshots.
      this.stoppedAtBoundary = true;
      this.stopAt = null;
      this.awaitingBoundarySeekMs = null;
      this.audio.setPlaybackBoundary?.(null);
      this.audio.pause();
      this.setPosition(stop);
      this.restore();
      this.update({ waiting: this.state.intensive });
    }
    this.update({
      timeMs: Math.max(0, Math.round(this.positionMs())),
      durationMs: Number.isFinite(this.audio.duration) && this.audio.duration > 0
        ? Math.round(this.audio.duration * 1000)
        : this.catalogDurationMs,
      playing: !this.audio.paused && !this.audio.ended,
      active: this.state.waiting
        ? this.waitingAfter
        : activeReadingIndex(this.sentences, this.positionMs()),
    });
  };
  async play(): Promise<void> {
    // WebKit can restart from zero if play() races a seek away from EOF.
    // Leave ordinary seeks and native players on the immediate play path.
    this.resumeAfterSeek?.(false);
    if (this.seekingFromEnd && this.audio.seeking) {
      return new Promise<void>((resolve, reject) => {
        this.resumeAfterSeek = (resume) => {
          this.resumeAfterSeek = undefined;
          if (resume) this.play().then(resolve, reject);
          else resolve();
        };
      });
    }
    if (this.state.waiting) {
      const next = this.sentences.findIndex(
        (s, i) => i > this.waitingAfter && s.startMs !== undefined,
      );
      this.update({ waiting: false });
      if (next >= 0)
        this.setPosition(this.sentences[next].startMs!);
      else if (
        this.blobEndMs !== null ||
        this.audio.ended ||
        (Number.isFinite(this.audio.duration) &&
          this.audio.currentTime >= this.audio.duration)
      )
        return;
    }
    if (this.blobEndMs !== null) this.setPosition(0);
    if (this.stopAt === null) this.armIntensive();
    try {
      this.stoppedAtBoundary = false;
      await this.audio.play();
      this.tick();
    } catch (e) {
      this.release?.();
      this.release = undefined;
      this.restore();
      this.update({
        playing: false,
        error: e instanceof Error ? e.message : "Tap Play to allow audio.",
      });
      throw e;
    }
  }
  pause() {
    this.resumeAfterSeek?.(false);
    this.audio.pause();
    this.restore();
    this.tick();
  }
  seek(ms: number) {
    this.resumeAfterSeek?.(false);
    this.stoppedAtBoundary = false;
    this.restore();
    this.stopAt = null;
    this.awaitingBoundarySeekMs = null;
    this.audio.setPlaybackBoundary?.(null);
    this.update({ waiting: false });
    const target = Math.max(
      0,
      Math.min(ms, this.state.durationMs || Infinity),
    );
    const { ended, duration, currentTime } = this.audio;
    const atEnd = ended || (Number.isFinite(duration) && currentTime >= duration);
    this.setPosition(target);
    this.seekingFromEnd = atEnd && target < duration * 1000 && this.audio.seeking;
    this.armIntensive();
    this.tick();
    // Set this after the synchronous tick above. Native currentTime setters
    // optimistically expose the target before the bridge has actually sought.
    if (this.stopAt !== null) this.awaitingBoundarySeekMs = target;
  }
  setRate(rate: number) {
    if (![0.5, 0.75, 1, 1.25, 1.5, 2].includes(rate)) return;
    this.restoreRate = null;
    this.audio.playbackRate = rate;
    this.update({ rate });
  }
  setIntensive(enabled: boolean) {
    this.stopAt = null;
    this.awaitingBoundarySeekMs = null;
    this.audio.setPlaybackBoundary?.(null);
    this.update({ intensive: enabled, waiting: false });
    this.armIntensive();
  }
  async clip(startMs: number, endMs: number, slow = false) {
    if (endMs <= startMs) return;
    this.pause();
    this.seek(startMs);
    this.stopAt = endMs;
    this.awaitingBoundarySeekMs = startMs;
    this.audio.setPlaybackBoundary?.(endMs);
    this.waitingAfter = activeReadingIndex(this.sentences, startMs);
    if (slow) {
      this.restoreRate = this.state.rate;
      this.audio.playbackRate = Math.max(0.25, this.state.rate / 2);
    }
    try {
      await this.play();
    } catch (error) {
      this.stopAt = null;
      this.awaitingBoundarySeekMs = null;
      this.audio.setPlaybackBoundary?.(null);
      throw error;
    }
  }
  /** Start a selected passage and continue naturally into later passages.
   * Sentence mode still arms its normal stop boundary through seek(). */
  async playFromSentence(index: number) {
    const sentence = this.sentences[index];
    if (sentence?.startMs === undefined) return;
    this.pause();
    this.seek(sentence.startMs);
    await this.play();
  }
  async replay(slow = false, previous = false) {
    const time = this.positionMs();
    let i = this.state.waiting
      ? this.waitingAfter
      : activeReadingIndex(this.sentences, time);
    if (i < 0) {
      for (let n = 0; n < this.sentences.length; n++)
        if ((this.sentences[n].startMs ?? Infinity) <= time) i = n;
    }
    if (previous) {
      for (let n = i - 1; n >= 0; n--)
        if (this.sentences[n].startMs !== undefined) {
          i = n;
          break;
        }
    }
    if (i < 0) i = this.sentences.findIndex((s) => s.startMs !== undefined);
    if (i < 0) {
      this.seek(time - 10000);
      await this.play();
      return;
    }
    const s = this.sentences[i];
    await this.clip(s.startMs!, s.endMs!, slow);
  }
  setSleep(minutes: number | null) {
    const deadline =
      minutes && minutes > 0 ? Date.now() + minutes * 60000 : null;
    this.audio.setSleepDeadline?.(deadline);
    this.update({ sleepUntil: deadline });
  }
  dispose() {
    this.audio.setPlaybackBoundary?.(null);
    this.audio.setSleepDeadline?.(null);
    this.pause();
    clearInterval(this.timer);
    for (const [name, fn] of this.handlers)
      this.audio.removeEventListener(name, fn);
    this.release?.();
    this.release = undefined;
    this.listeners.clear();
  }
}
