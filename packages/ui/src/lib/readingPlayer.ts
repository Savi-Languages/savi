import { setPlaybackBoundary } from "./playbackBoundary";
import {
  activeReadingIndex,
  mostRecentReadingIndex,
  type ReadingSentence,
} from "./reading";

// The player already announces these errors beside its controls.
export class ReadingPlaybackError extends Error {}

const unsupportedAudio = "This device cannot play this audio format.";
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
  prepareClipSeek?: (seek: () => void) => Promise<void>;
  setPlaybackBoundary?: (ms: number | null) => void;
  setSleepDeadline?: (ms: number | null) => void;
};
export class ReadingPlayer {
  private listeners = new Set<() => void>();
  private playRequest = 0;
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
  private timer?: ReturnType<typeof setInterval>;
  private sleepTimer?: ReturnType<typeof setTimeout>;
  private resumeMs: number | null = null;
  private resumeAttempts = 0;
  private resumeSeekAt = 0;
  private stopAt: number | null = null;
  private settling: { seconds: number; retries: number } | null = null;
  private stoppedAtBoundary = false;
  private waitingAfter = -1;
  private restoreRate: number | null = null;
  private release: (() => void) | undefined;
  private handlers: [string, EventListener][] = [];
  constructor(
    readonly audio: ReaderAudio,
    readonly sentences: ReadingSentence[],
    private hold: () => () => void = () => () => {},
    private onEpisodeEnded?: () => void,
    private dialogue?: readonly number[],
  ) {
    audio.preservesPitch = true;
    const listen = (name: string, fn: () => void) => {
      audio.addEventListener(name, fn);
      this.handlers.push([name, fn]);
    };
    listen("playing", () => {
      this.timer ??= setInterval(this.tick, 50);
      this.release ??= this.hold();
      this.update({ error: "" });
      this.tick();
    });
    listen("pause", () => {
      this.stopPolling();
      this.release?.();
      this.release = undefined;
      this.tick();
    });
    listen("ended", () => {
      this.stopPolling();
      // Native sentence boundaries can surface as `ended`; those still have a
      // stop boundary armed and must never advance the episode.
      const stoppedAtBoundary = this.stopAt !== null || this.stoppedAtBoundary;
      this.release?.();
      this.release = undefined;
      this.restore();
      this.tick();
      if (!stoppedAtBoundary && this.audio.ended) this.onEpisodeEnded?.();
    });
    for (const event of [
      "timeupdate",
      "loadedmetadata",
      "durationchange",
      "progress",
      "canplay",
    ])
      listen(event, this.tick);
    listen("seeked", () => {
      const stop = this.settling;
      if (stop && !audio.seeking && audio.paused) {
        if (Math.abs(audio.currentTime - stop.seconds) <= 0.05 || !stop.retries)
          this.settling = null;
        else {
          stop.retries--;
          audio.currentTime = stop.seconds;
        }
      }
      this.tick();
    });
    listen("error", () => {
      this.stopPolling();
      this.release?.();
      this.release = undefined;
      this.restore();
      this.update({
        playing: false,
        error:
          audio.error?.code === 4
            ? unsupportedAudio
            : "Audio could not load. Try playing it again.",
      });
    });
    if (!audio.paused && !audio.ended) this.timer = setInterval(this.tick, 50);
  }
  private stopPolling() {
    clearInterval(this.timer);
    this.timer = undefined;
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
  recentPassage(time: number) {
    const i = mostRecentReadingIndex(this.sentences, time);
    return this.dialogue?.[i] ?? i;
  }
  private nextPassage(after: number, fromMs = 0) {
    return this.sentences.findIndex(
      (s, i) =>
        i > after &&
        s.startMs !== undefined &&
        s.startMs >= fromMs &&
        (!this.dialogue || this.dialogue[i] === i),
    );
  }
  hasNextPassage(after: number) {
    return this.nextPassage(after) >= 0;
  }
  private armIntensive() {
    if (!this.state.intensive) return;
    const time = this.audio.currentTime * 1000;
    const i = this.recentPassage(time);
    const next =
      i >= 0 && time < this.sentences[i].endMs! ? i : this.nextPassage(i, time);
    if (next >= 0) {
      this.stopAt = this.sentences[next].endMs!;
      this.waitingAfter = next;
    } else this.stopAt = null;
    setPlaybackBoundary(this.audio, this.stopAt);
  }
  get positionRestored() {
    return this.resumeMs === null;
  }
  restorePosition(ms: number) {
    this.settling = null;
    this.resumeMs = Math.max(0, ms);
    this.resumeAttempts = 0;
    this.tick();
  }
  private resumeIfReady() {
    if (this.resumeMs === null || !this.audio.readyState) return;
    const { duration, seekable } = this.audio;
    let target = this.resumeMs / 1000;
    if (target > 0) {
      if (!(duration > 0)) return;
      if (target > duration) {
        // A partial download can temporarily advertise a shorter duration.
        // Only clamp an old bookmark once the whole shorter file is present.
        const { buffered } = this.audio;
        if (
          seekable &&
          (buffered.length !== 1 ||
            buffered.start(0) > 0.001 ||
            buffered.end(0) < duration - 0.001)
        )
          return;
        target = duration;
      }
      if (seekable) {
        let available = false;
        for (let i = 0; i < seekable.length; i++) {
          if (seekable.start(i) <= target && target <= seekable.end(i)) {
            available = true;
            break;
          }
        }
        if (!available) return;
      }
    }
    // WebKit can expose the requested clock immediately and then complete
    // the first seek at zero as playback starts. Keep the saved position
    // pending until the decoder has actually settled near the target.
    if (this.audio.seeking) return;
    const tolerance = this.resumeAttempts || target === 0 ? 0.125 : 0.001;
    // Playback may advance while the seeked event awaits the main thread.
    const advance =
      this.resumeAttempts && !this.audio.paused
        ? ((performance.now() - this.resumeSeekAt) * this.audio.playbackRate) /
          1000
        : 0;
    const offset = this.audio.currentTime - target;
    if (offset < -tolerance || offset > tolerance + advance) {
      if (this.resumeAttempts >= 3) {
        if (!this.audio.paused) this.audio.pause();
        this.update({
          error:
            "Couldn’t resume here. Tap Play to retry or " +
            "choose a time on the timeline.",
        });
        return;
      }
      this.resumeAttempts++;
      this.resumeSeekAt = performance.now();
      this.audio.currentTime = target;
      if (
        this.audio.seeking ||
        Math.abs(this.audio.currentTime - target) > 0.125
      )
        return;
    }
    this.resumeMs = null;
    this.stoppedAtBoundary = false;
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    this.update({ waiting: false, timeMs: Math.round(target * 1000) });
    this.armIntensive();
  }
  tick = () => {
    this.resumeIfReady();
    if (this.state.sleepUntil !== null && Date.now() >= this.state.sleepUntil) {
      this.setSleep(null);
      this.audio.pause();
      this.restore();
    }
    const duration = this.audio.duration;
    // A transcript ends on a whole millisecond, audio on an exact sample.
    const stopSeconds =
      this.stopAt === null
        ? null
        : Math.min(this.stopAt / 1000, duration > 0 ? duration : Infinity);
    if (stopSeconds !== null && this.audio.currentTime >= stopSeconds) {
      // NativeAudio delivers timeupdate before ended. Retain why we stopped
      // after consuming the boundary, including repeated native snapshots.
      this.stoppedAtBoundary = true;
      this.stopAt = null;
      setPlaybackBoundary(this.audio, null);
      if (!this.audio.paused) this.audio.pause();
      if (this.audio.currentTime !== stopSeconds) {
        // WebKit can expose the requested time before the decoder lands.
        if (!this.audio.setPlaybackBoundary)
          this.settling = { seconds: stopSeconds, retries: 2 };
        this.audio.currentTime = stopSeconds;
      }
      this.restore();
      this.update({ waiting: this.state.intensive });
    }
    this.update({
      timeMs: Math.max(0, Math.round(this.audio.currentTime * 1000)),
      durationMs: Number.isFinite(duration) ? Math.round(duration * 1000) : 0,
      playing: !this.audio.paused && !this.audio.ended,
      active: this.state.waiting
        ? this.waitingAfter
        : activeReadingIndex(this.sentences, this.audio.currentTime * 1000),
    });
  };
  async play() {
    this.settling = null;
    const request = ++this.playRequest;
    if (this.resumeMs !== null && this.resumeAttempts >= 3)
      this.resumeAttempts = 0;
    if (this.state.waiting) {
      const next = this.nextPassage(this.waitingAfter);
      this.update({ waiting: false });
      if (next >= 0)
        this.audio.currentTime = this.sentences[next].startMs! / 1000;
      else if (
        this.audio.ended ||
        (Number.isFinite(this.audio.duration) &&
          this.audio.currentTime >= this.audio.duration)
      )
        return;
    }
    if (this.stopAt === null) this.armIntensive();
    try {
      this.stoppedAtBoundary = false;
      await this.audio.play();
      this.tick();
    } catch (e) {
      if (request !== this.playRequest) return;
      const name = e instanceof Error ? e.name : "";
      if (name === "AbortError") return;
      this.release?.();
      this.release = undefined;
      this.restore();
      const message =
        name === "NotAllowedError"
          ? "Tap Play to start the audio."
          : name === "NotSupportedError"
            ? unsupportedAudio
            : "Audio could not play. Try again.";
      this.update({ playing: false, error: message });
      throw new ReadingPlaybackError(message, { cause: e });
    }
  }
  pause() {
    this.playRequest++;
    this.audio.pause();
    this.restore();
    this.tick();
  }
  seekBy(offsetMs: number) {
    // Input and media-session actions may arrive between clock updates.
    this.seek((this.resumeMs ?? this.audio.currentTime * 1000) + offsetMs);
  }
  seek(ms: number, armIntensive = true) {
    this.settling = null;
    const restoring = this.resumeMs !== null;
    this.resumeMs = null;
    if (restoring) this.update({ error: "" });
    this.stoppedAtBoundary = false;
    this.restore();
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    this.update({ waiting: false });
    const target = Math.max(
      0,
      Math.min(ms / 1000, this.audio.duration || Infinity),
    );
    if (
      this.audio.prepareClipSeek ||
      this.audio.seeking ||
      this.audio.currentTime !== target
    )
      this.audio.currentTime = target;
    if (armIntensive) this.armIntensive();
    this.tick();
  }
  setRate(rate: number) {
    if (![0.5, 0.75, 1, 1.25, 1.5, 2].includes(rate)) return;
    this.restoreRate = null;
    this.audio.playbackRate = rate;
    this.update({ rate });
  }
  setIntensive(enabled: boolean) {
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    this.update({ intensive: enabled, waiting: false });
    this.armIntensive();
  }
  async clip(startMs: number, endMs: number, slow = false) {
    if (endMs <= startMs) return;
    this.pause();
    if (this.audio.prepareClipSeek) {
      const request = this.playRequest;
      try {
        await this.audio.prepareClipSeek(() => {
          // A paused device can still report the previous clip's end while
          // seeking. Arm the new boundary after the seek is acknowledged.
          if (request === this.playRequest) this.seek(startMs, false);
        });
      } catch (error) {
        if (request === this.playRequest) throw error;
        return;
      }
      if (request !== this.playRequest) return;
    } else this.seek(startMs, false);
    this.stopAt = endMs;
    setPlaybackBoundary(this.audio, endMs);
    this.waitingAfter = activeReadingIndex(this.sentences, startMs);
    if (slow) {
      this.restoreRate = this.state.rate;
      this.audio.playbackRate = Math.max(0.25, this.state.rate / 2);
    }
    await this.play();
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
    const time = this.audio.currentTime * 1000;
    let i = this.state.waiting ? this.waitingAfter : this.recentPassage(time);
    if (previous) {
      for (let n = i - 1; n >= 0; n--) {
        if (this.sentences[n].startMs === undefined) continue;
        const previousIndex = this.dialogue?.[n] ?? n;
        if (previousIndex >= 0) i = previousIndex;
        break;
      }
    }
    if (i < 0) i = this.nextPassage(-1);
    if (i < 0) {
      this.seek(time - 10000);
      await this.play();
      return;
    }
    const s = this.sentences[i];
    await this.clip(s.startMs!, s.endMs!, slow);
  }
  setSleep(minutes: number | null) {
    clearTimeout(this.sleepTimer);
    const deadline =
      minutes && minutes > 0 ? Date.now() + minutes * 60000 : null;
    if (deadline !== null) {
      const expire = () => {
        const remaining = deadline - Date.now();
        if (remaining > 0) this.sleepTimer = setTimeout(expire, remaining);
        else this.tick();
      };
      this.sleepTimer = setTimeout(expire, deadline - Date.now());
    }
    this.audio.setSleepDeadline?.(deadline);
    this.update({ sleepUntil: deadline });
  }
  dispose() {
    this.settling = null;
    setPlaybackBoundary(this.audio, null);
    this.audio.setSleepDeadline?.(null);
    this.pause();
    this.stopPolling();
    clearTimeout(this.sleepTimer);
    for (const [name, fn] of this.handlers)
      this.audio.removeEventListener(name, fn);
    this.release?.();
    this.release = undefined;
    this.listeners.clear();
  }
}
