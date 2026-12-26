import { activeReadingIndex, type ReadingSentence } from "./reading";
export interface ReadingPlayback {
  timeMs: number;
  durationMs: number;
  playing: boolean;
  active: number;
  displayActive: number;
  rate: number;
  intensive: boolean;
  waiting: boolean;
  sleepUntil: number | null;
  error: string;
}
const outsideAudio = "This passage starts outside this audiobook.";

export function nextReadingAudioIndex(
  sentences: ReadingSentence[],
  after: number,
  durationMs: number,
): number {
  return sentences.findIndex(
    (sentence, i) =>
      i > after &&
      sentence.startMs !== undefined &&
      sentence.startMs < durationMs,
  );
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
    displayActive: -1,
    rate: 1,
    intensive: false,
    waiting: false,
    sleepUntil: null,
    error: "",
  };
  private timer: ReturnType<typeof setInterval>;
  private stopAt: number | null = null;
  private stoppedAtBoundary = false;
  /** A queued pause event can arrive after a backward seek was requested. Do
   * not interpret that stale pre-seek position as the new boundary ending
   * until playback confirms the new position. */
  private awaitingBoundarySeekMs: number | null = null;
  private endMs: number | null = null;
  private pendingResume: { seekMs?: number; landed?: boolean } | null = null;
  private waitingAfter = -1;
  private restoreRate: number | null = null;
  private release: (() => void) | undefined;
  private handlers: [string, EventListener][] = [];
  private pendingStartMs: number | null = null;
  private continuingTail = false;
  private readonly catalogDurationMs: number;
  constructor(
    readonly audio: ReaderAudio,
    readonly sentences: ReadingSentence[],
    private hold: () => () => void = () => () => {},
    private initialMs = 0,
    private onEpisodeEnded?: () => void,
  ) {
    this.catalogDurationMs = sentences.reduce(
      (duration, sentence) => Math.max(duration, sentence.endMs ?? 0),
      0,
    );
    this.state.timeMs = initialMs;
    this.state.durationMs = this.shownDurationMs;
    audio.preservesPitch = true;
    const listen = (name: string, fn: () => void) => {
      audio.addEventListener(name, fn);
      this.handlers.push([name, fn]);
    };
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
          "This audio could not play. Choose a supported audio file to " +
          "replace it.",
      });
    });
    if (initialMs && audio.readyState >= 1) this.tick();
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
  private get positionMs() {
    return (
      this.pendingResume?.seekMs ??
      (this.initialMs || (this.endMs ?? this.audio.currentTime * 1000))
    );
  }
  private get durationMs() {
    const seconds = this.audio.duration;
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Infinity;
  }
  private get shownDurationMs() {
    return Number.isFinite(this.durationMs)
      ? Math.round(this.durationMs)
      : this.catalogDurationMs;
  }
  private checkStart(ms: number) {
    if (ms >= this.durationMs) throw Error(outsideAudio);
  }
  private setPosition(ms: number) {
    const duration = this.audio.duration * 1000;
    // WebKit may request a byte range past the local file when seeking
    // exactly to its end. Keep the position until play or the next seek.
    if (
      !this.audio.setPlaybackBoundary &&
      this.audio.src?.startsWith("blob:") &&
      duration > 0 &&
      ms >= duration
    ) {
      this.endMs = duration;
      if (!this.audio.paused) this.audio.pause();
      return;
    }
    this.endMs = null;
    this.audio.currentTime = ms / 1000;
  }
  private armIntensive() {
    if (!this.state.intensive || this.continuingTail) return;
    this.awaitingBoundarySeekMs = null;
    const time = this.positionMs;
    const i = activeReadingIndex(this.sentences, time);
    const next =
      i >= 0
        ? i
        : this.sentences.findIndex(
            (s) =>
              s.startMs !== undefined &&
              s.startMs >= time &&
              s.startMs < this.durationMs,
          );
    if (next >= 0) {
      this.stopAt = Math.min(this.sentences[next].endMs!, this.durationMs);
      this.waitingAfter = next;
    } else this.stopAt = null;
    this.audio.setPlaybackBoundary?.(this.stopAt);
  }
  tick = (observedMediaState = false) => {
    if (this.state.sleepUntil !== null && Date.now() >= this.state.sleepUntil) {
      this.update({ sleepUntil: null });
      this.audio.setSleepDeadline?.(null);
      this.audio.pause();
      this.restore();
    }
    if (
      this.pendingStartMs !== null &&
      this.audio.readyState >= 1 &&
      Number.isFinite(this.durationMs)
    ) {
      const start = this.pendingStartMs;
      this.pendingStartMs = null;
      if (start >= this.durationMs) {
        this.initialMs = 0;
        if (this.pendingResume) this.pendingResume = {};
        this.awaitingBoundarySeekMs = null;
        this.stopAt = null;
        this.audio.setPlaybackBoundary?.(null);
        this.audio.pause();
        this.restore();
        this.update({ error: outsideAudio });
        return;
      }
    }
    if (this.initialMs && this.audio.readyState >= 1) {
      const target = this.initialMs;
      this.initialMs = 0;
      this.setPosition(Math.min(target, this.durationMs));
      if (this.stopAt === null) this.armIntensive();
    }
    if (this.stopAt !== null && this.stopAt > this.durationMs) {
      this.stopAt = this.durationMs;
      this.audio.setPlaybackBoundary?.(this.stopAt);
    }
    const mediaTime = this.audio.currentTime * 1000;
    const time = this.positionMs;
    if (
      this.awaitingBoundarySeekMs !== null &&
      observedMediaState &&
      !this.audio.paused &&
      !this.audio.ended &&
      (!this.audio.setPlaybackBoundary ||
        (mediaTime >= Math.max(0, this.awaitingBoundarySeekMs - 100) &&
          mediaTime <= this.awaitingBoundarySeekMs + 1000))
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
    const active = this.state.waiting
      ? this.waitingAfter
      : activeReadingIndex(this.sentences, this.positionMs);
    this.update({
      timeMs: Math.max(0, Math.round(this.positionMs)),
      durationMs: this.shownDurationMs,
      playing: !this.audio.paused && !this.audio.ended,
      active,
      displayActive: active >= 0 ? active : this.state.displayActive,
    });
  };
  async play() {
    if (this.state.waiting) {
      const next = nextReadingAudioIndex(
        this.sentences,
        this.waitingAfter,
        this.durationMs,
      );
      this.update({ waiting: false });
      if (next >= 0) this.setPosition(this.sentences[next].startMs!);
      else if (
        this.endMs !== null ||
        this.audio.ended ||
        this.audio.currentTime * 1000 >= this.durationMs
      )
        return;
      else this.continuingTail = true;
    } else if (
      this.endMs !== null ||
      (this.audio.ended && this.positionMs >= this.durationMs)
    ) {
      this.seek(0);
    }
    if (this.stopAt === null) this.armIntensive();
    try {
      this.stoppedAtBoundary = false;
      await this.audio.play();
      this.tick();
    } catch (e) {
      this.release?.();
      this.release = undefined;
      this.restore();
      const error = this.state.error === outsideAudio ? Error(outsideAudio) : e;
      this.update({
        playing: false,
        error:
          error instanceof Error ? error.message : "Tap Play to allow audio.",
      });
      throw error;
    }
  }
  pause() {
    this.audio.pause();
    this.restore();
    this.tick();
  }
  resumeAt(ms: number, ready: () => void) {
    const a = this.audio;
    this.initialMs = 0;
    const stream = !a.setPlaybackBoundary && /^https?:/.test(a.src);
    // Set the browser's default start before an early tap can play from
    // zero. Seeking again on loadedmetadata can stall an active WebKit
    // range request. Keep native and blob EOF handling in seek().
    const loading = stream && a.readyState === 0;
    let primed = loading && ms === 0;
    if (loading && ms > 0) {
      try {
        a.currentTime = ms / 1000;
        primed = true;
      } catch {
        // Some media elements only accept a seek after metadata arrives.
      }
    }
    const resume = () => {
      // A passage tap, scrub or replay while loading takes precedence.
      // Reapply its position without cancelling a pending clip boundary.
      const pending = this.pendingResume;
      const seekMs = pending?.seekMs;
      this.pendingResume = null;
      if (this.state.error === outsideAudio) {
        ready();
        return;
      }
      if (seekMs !== undefined) {
        const target = Math.min(seekMs, this.durationMs || Infinity);
        const delta = this.positionMs - target;
        const advanced = stream && pending?.landed && !a.paused && delta > 0;
        if (!advanced && Math.abs(delta) > 50) this.setPosition(target);
        this.tick();
        ready();
        return;
      }
      // Metadata events can run late on a busy main thread. A primed
      // stream already playing past the target must not be rewound.
      const offset = a.currentTime * 1000 - ms;
      const advancing = primed && !a.paused && offset >= 0;
      if (!stream || (!advancing && Math.abs(offset) > 50)) this.seek(ms);
      else {
        this.armIntensive();
        this.tick();
      }
      ready();
    };
    if (a.readyState >= 1) resume();
    else {
      this.pendingResume = {};
      a.addEventListener("loadedmetadata", resume, { once: true });
      this.handlers.push(["loadedmetadata", resume]);
    }
  }
  seek(ms: number) {
    // A scrub is bounded by the visible timeline until metadata arrives.
    // A clip may start in the audio tail beyond the last transcript cue.
    const duration = this.durationMs;
    const limit = Number.isFinite(duration)
      ? duration
      : this.catalogDurationMs || Infinity;
    this.seekPosition(ms, limit);
  }
  private seekPosition(ms: number, limit: number) {
    this.stoppedAtBoundary = false;
    this.pendingStartMs = null;
    this.continuingTail = false;
    this.endMs = null;
    this.restore();
    this.stopAt = null;
    this.awaitingBoundarySeekMs = null;
    this.audio.setPlaybackBoundary?.(null);
    const target = Math.max(0, Math.min(ms, limit));
    this.update({ waiting: false, timeMs: target, displayActive: -1 });
    if (this.pendingResume) this.pendingResume = { seekMs: target };
    this.initialMs =
      !this.pendingResume && this.audio.readyState < 1 ? target : 0;
    try {
      this.setPosition(target);
      if (this.pendingResume)
        this.pendingResume.landed =
          Math.abs(this.audio.currentTime * 1000 - target) <= 50;
    } catch (error) {
      if (this.audio.readyState !== 0) throw error;
      // Arm the boundary now and retry the seek on loadedmetadata.
    }
    this.armIntensive();
    this.tick();
    // Set this after the synchronous tick above. Native currentTime setters
    // optimistically expose the target before the bridge has actually sought.
    if (this.audio.setPlaybackBoundary && this.stopAt !== null)
      this.awaitingBoundarySeekMs = target;
  }
  setRate(rate: number) {
    if (![0.5, 0.75, 1, 1.25, 1.5, 2].includes(rate)) return;
    this.restoreRate = null;
    this.audio.playbackRate = rate;
    this.update({ rate });
  }
  setIntensive(enabled: boolean) {
    this.continuingTail = false;
    this.stopAt = null;
    this.awaitingBoundarySeekMs = null;
    this.audio.setPlaybackBoundary?.(null);
    this.update({ intensive: enabled, waiting: false });
    this.armIntensive();
  }
  seekToAudio(ms: number) {
    this.checkStart(ms);
    this.seekPosition(ms, this.durationMs);
    if (!Number.isFinite(this.durationMs)) this.pendingStartMs = ms;
  }
  async clip(startMs: number, endMs: number, slow = false) {
    if (endMs <= startMs) return;
    this.checkStart(startMs);
    this.pause();
    this.seekToAudio(startMs);
    this.stopAt = Math.min(endMs, this.durationMs);
    this.awaitingBoundarySeekMs = startMs;
    this.audio.setPlaybackBoundary?.(this.stopAt);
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
    const time = this.positionMs;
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
