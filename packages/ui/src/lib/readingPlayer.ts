import { setPlaybackBoundary } from "./playbackBoundary";
import {
  activeReadingIndex,
  mostRecentReadingIndex,
  type ReadingSentence,
} from "./reading";

// The player already announces these errors beside its controls.
export class ReadingPlaybackError extends Error {}

const unsupportedAudio = "This device cannot play this audio format.";
const outsideAudio = "This passage starts outside this audiobook.";
export interface ReadingPlayback {
  timeMs: number;
  durationMs: number;
  playing: boolean;
  active: number;
  displayActive: number;
  rate: number;
  intensive: boolean;
  repeating?: boolean;
  repeatCount?: 1 | 2 | 5 | "infinite";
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
  private pass = 1;
  private wantsPlay = false;
  private playRequest = 0;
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
  private timer?: ReturnType<typeof setInterval>;
  private sleepTimer?: ReturnType<typeof setTimeout>;
  private resumeMs: number | null = null;
  private resumeAttempts = 0;
  private resumeSeekAt = 0;
  private stopAt: number | null = null;
  private readonly catalogDurationMs: number;
  private pendingSeek: { target: number; landed: boolean } | null = null;
  private resumeReady: (() => void) | null = null;
  private primedStream = false;
  private pendingStartMs: number | null = null;
  private awaitingBoundarySeekMs: number | null = null;
  private endMs: number | null = null;
  private continuingTail = false;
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
    initialMs = 0,
    private onEpisodeEnded?: () => void,
    private dialogue?: readonly number[],
  ) {
    this.catalogDurationMs = sentences.reduce(
      (duration, sentence) => Math.max(duration, sentence.endMs ?? 0),
      0,
    );
    audio.preservesPitch = true;
    const listen = (name: string, fn: () => void) => {
      audio.addEventListener(name, fn);
      this.handlers.push([name, fn]);
    };
    listen("playing", () => {
      this.timer ??= setInterval(this.tick, 50);
      this.release ??= this.hold();
      this.update({ error: "" });
      this.tick(true);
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
      listen(event, () => this.tick(true));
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
    if (initialMs) this.restorePosition(initialMs);
    else this.tick();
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
  private get durationMs() {
    const seconds = this.audio.duration;
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Infinity;
  }
  private get positionMs() {
    return (
      this.pendingSeek?.target ??
      this.resumeMs ??
      this.endMs ??
      this.audio.currentTime * 1000
    );
  }
  private get streamedAudio() {
    return !this.audio.setPlaybackBoundary && /^https?:/.test(this.audio.src);
  }
  private setPosition(ms: number) {
    // WebKit can request a byte range past the local file at exact EOF.
    if (
      !this.audio.setPlaybackBoundary &&
      this.audio.src?.startsWith("blob:") &&
      ms >= this.durationMs
    ) {
      this.endMs = this.durationMs;
      if (!this.audio.paused) this.audio.pause();
      return;
    }
    this.endMs = null;
    if (
      this.audio.prepareClipSeek ||
      this.audio.setPlaybackBoundary ||
      this.audio.seeking ||
      this.audio.currentTime !== ms / 1000
    )
      this.audio.currentTime = ms / 1000;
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
        s.startMs < this.durationMs &&
        (!this.dialogue || this.dialogue[i] === i),
    );
  }
  hasNextPassage(after: number) {
    return this.nextPassage(after) >= 0;
  }
  private armIntensive() {
    if ((!this.state.intensive && !this.state.repeating) || this.continuingTail)
      return;
    const time = this.positionMs;
    const active = activeReadingIndex(this.sentences, time);
    const i = this.dialogue?.[active] ?? active;
    const next =
      i >= 0 && time < this.sentences[i].endMs!
        ? i
        : this.nextPassage(this.recentPassage(time), time);
    if (
      next >= 0 &&
      this.state.repeating &&
      this.pass === this.state.repeatCount &&
      !this.hasNextPassage(next)
    )
      return;
    if (next >= 0) {
      this.stopAt = Math.min(this.sentences[next].endMs!, this.durationMs);
      this.waitingAfter = next;
    } else this.stopAt = null;
    setPlaybackBoundary(this.audio, this.stopAt);
  }
  get positionRestored() {
    return this.resumeMs === null && this.pendingSeek === null;
  }
  get checkpointPositionMs() {
    // A timeline seek can be saved before the decoder is ready. Preserve
    // the existing checkpoint while restoring it or validating a passage.
    if (this.resumeMs !== null || this.pendingStartMs !== null) return;
    return this.pendingSeek
      ? Math.round(this.pendingSeek.target)
      : this.state.timeMs;
  }
  resumeAt(ms: number, ready: () => void) {
    this.resumeReady = ready;
    this.primedStream = false;
    if (this.streamedAudio && this.audio.readyState === 0) {
      try {
        if (ms > 0) this.setPosition(ms);
        this.primedStream = true;
      } catch {
        // Some elements cannot accept a default start before metadata.
      }
    }
    this.restorePosition(ms);
  }
  restorePosition(ms: number) {
    this.settling = null;
    this.pendingSeek = null;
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
    const advancing = this.primedStream && !this.audio.paused && offset >= 0;
    if (!advancing && (offset < -tolerance || offset > tolerance + advance)) {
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
      this.setPosition(target * 1000);
      if (
        this.endMs === null &&
        (this.audio.seeking ||
          Math.abs(this.audio.currentTime - target) > 0.125)
      )
        return;
    }
    this.resumeMs = null;
    this.primedStream = false;
    this.stoppedAtBoundary = false;
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    this.update({ waiting: false, timeMs: Math.round(this.positionMs) });
    this.armIntensive();
  }
  private applyPendingSeek() {
    const seek = this.pendingSeek;
    if (!seek || this.audio.readyState === 0) return;
    this.pendingSeek = null;
    const target = Math.min(seek.target, this.durationMs);
    const delta = this.audio.currentTime * 1000 - target;
    const advancing =
      this.streamedAudio && seek.landed && !this.audio.paused && delta > 0;
    if (!advancing && Math.abs(delta) > 50) this.setPosition(target);
    if (this.stopAt === null) this.armIntensive();
  }
  tick = (observedMediaState = false) => {
    if (
      this.pendingStartMs !== null &&
      this.audio.readyState > 0 &&
      Number.isFinite(this.durationMs)
    ) {
      const start = this.pendingStartMs;
      this.pendingStartMs = null;
      if (start >= this.durationMs) {
        this.pendingSeek = null;
        this.awaitingBoundarySeekMs = null;
        this.stopAt = null;
        setPlaybackBoundary(this.audio, null);
        this.pause();
        this.update({ error: outsideAudio });
        return;
      }
    }
    this.applyPendingSeek();
    this.resumeIfReady();
    if (this.state.sleepUntil !== null && Date.now() >= this.state.sleepUntil) {
      this.setRepeat(false);
      this.setSleep(null);
      this.audio.pause();
      this.restore();
    }
    if (this.stopAt !== null && this.stopAt > this.durationMs) {
      this.stopAt = this.durationMs;
      setPlaybackBoundary(this.audio, this.stopAt);
    }
    const mediaMs = this.audio.currentTime * 1000;
    const awaited = this.awaitingBoundarySeekMs;
    if (
      awaited !== null &&
      observedMediaState &&
      !this.audio.paused &&
      !this.audio.ended &&
      mediaMs >= Math.max(0, awaited - 100) &&
      mediaMs <= awaited + 1000
    )
      this.awaitingBoundarySeekMs = null;
    const duration = this.audio.duration;
    // A transcript ends on a whole millisecond, audio on an exact sample.
    const stopSeconds =
      this.stopAt === null
        ? null
        : Math.min(this.stopAt / 1000, duration > 0 ? duration : Infinity);
    if (
      stopSeconds !== null &&
      this.awaitingBoundarySeekMs === null &&
      this.pendingSeek === null &&
      this.resumeMs === null &&
      this.positionMs >= stopSeconds * 1000
    ) {
      // NativeAudio delivers timeupdate before ended. Retain why we stopped
      // after consuming the boundary, including repeated native snapshots.
      const loop = this.sentences[this.waitingAfter];
      const repeat = this.state.repeating && this.wantsPlay;
      this.stoppedAtBoundary = true;
      this.stopAt = null;
      setPlaybackBoundary(this.audio, null);
      if (!this.audio.paused) this.audio.pause();
      if (this.audio.currentTime !== stopSeconds) {
        // WebKit can expose the requested time before the decoder lands.
        if (!this.audio.setPlaybackBoundary)
          this.settling = { seconds: stopSeconds, retries: 2 };
        this.setPosition(stopSeconds * 1000);
      }
      this.restore();
      if (
        repeat &&
        loop?.startMs !== undefined &&
        loop.endMs !== undefined &&
        loop.startMs < stopSeconds * 1000
      ) {
        const more =
          this.state.repeatCount === "infinite" ||
          this.pass < (this.state.repeatCount ?? 1);
        const target = more
          ? this.waitingAfter
          : this.nextPassage(this.waitingAfter);
        if (target >= 0)
          void this.playFromTime(
            this.sentences[target].startMs!,
            more ? this.pass + 1 : 1,
          ).catch(() => this.setRepeat(false));
        return;
      }
      this.update({ waiting: this.state.intensive });
    }
    const active = this.state.waiting
      ? this.waitingAfter
      : activeReadingIndex(this.sentences, this.positionMs);
    this.update({
      timeMs: Math.max(0, Math.round(this.positionMs)),
      durationMs: Number.isFinite(this.durationMs)
        ? Math.round(this.durationMs)
        : this.catalogDurationMs,
      playing: !this.audio.paused && !this.audio.ended,
      active,
      displayActive: active >= 0 ? active : this.state.displayActive,
    });
    if (this.positionRestored && this.resumeReady) {
      const ready = this.resumeReady;
      this.resumeReady = null;
      ready();
    }
  };
  async play() {
    this.settling = null;
    const request = ++this.playRequest;
    if (this.resumeMs !== null && this.resumeAttempts >= 3)
      this.resumeAttempts = 0;
    if (this.state.waiting) {
      const next = this.nextPassage(this.waitingAfter);
      this.update({ waiting: false });
      if (next >= 0) this.setPosition(this.sentences[next].startMs!);
      else if (this.audio.ended || this.positionMs >= this.durationMs) return;
      else this.continuingTail = true;
    } else if (this.endMs !== null || this.positionMs >= this.durationMs) {
      this.seek(0);
    }
    if (this.stopAt === null) this.armIntensive();
    try {
      this.stoppedAtBoundary = false;
      this.wantsPlay = true;
      this.update({ playing: true });
      await this.audio.play();
      if (request !== this.playRequest) return;
      this.tick();
      if (this.state.error === outsideAudio) throw Error(outsideAudio);
    } catch (e) {
      if (request !== this.playRequest) return;
      this.wantsPlay = false;
      const name = e instanceof Error ? e.name : "";
      if (name === "AbortError") {
        this.tick();
        return;
      }
      this.release?.();
      this.release = undefined;
      this.restore();
      const message =
        name === "NotAllowedError"
          ? "Tap Play to start the audio."
          : name === "NotSupportedError"
            ? unsupportedAudio
            : this.state.error === outsideAudio
              ? outsideAudio
              : "Audio could not play. Try again.";
      this.stopAt = null;
      this.awaitingBoundarySeekMs = null;
      setPlaybackBoundary(this.audio, null);
      this.update({ playing: false, error: message });
      if (e instanceof Error && e.name === "Error" && message !== outsideAudio)
        throw e;
      throw new ReadingPlaybackError(message, { cause: e });
    }
  }
  pause() {
    this.wantsPlay = false;
    this.playRequest++;
    this.audio.pause();
    this.restore();
    this.tick();
  }
  seekBy(offsetMs: number) {
    // Media-session actions can arrive between published clock updates.
    this.seek(this.positionMs + offsetMs);
  }
  seek(ms: number) {
    const duration = Number.isFinite(this.durationMs)
      ? this.durationMs
      : this.catalogDurationMs || Infinity;
    this.seekPosition(Math.max(0, Math.min(ms, duration)));
  }
  seekToAudio(ms: number) {
    this.seekAudio(ms, true);
  }
  private seekAudio(ms: number, arm: boolean) {
    if (ms >= this.durationMs) throw Error(outsideAudio);
    this.seekPosition(Math.max(0, ms), arm);
    if (!Number.isFinite(this.durationMs)) this.pendingStartMs = ms;
  }
  private seekPosition(target: number, arm = true) {
    this.pass = 1;
    this.settling = null;
    const restoring = !this.positionRestored;
    this.resumeMs = null;
    this.primedStream = false;
    this.stoppedAtBoundary = false;
    this.continuingTail = false;
    this.pendingStartMs = null;
    this.awaitingBoundarySeekMs = null;
    this.endMs = null;
    this.restore();
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    this.update({
      waiting: false,
      displayActive: -1,
      ...(restoring ? { error: "" } : {}),
    });
    this.pendingSeek =
      this.audio.readyState === 0 ? { target, landed: false } : null;
    try {
      this.setPosition(target);
      if (this.pendingSeek)
        this.pendingSeek.landed =
          Math.abs(this.audio.currentTime * 1000 - target) <= 50;
    } catch (error) {
      if (!this.pendingSeek) throw error;
    }
    if (arm) this.armIntensive();
    if (
      this.audio.setPlaybackBoundary &&
      !this.audio.prepareClipSeek &&
      this.stopAt !== null
    )
      this.awaitingBoundarySeekMs = target;
    this.tick();
  }
  setRate(rate: number) {
    if (![0.5, 0.75, 1, 1.25, 1.5, 2].includes(rate)) return;
    this.restoreRate = null;
    this.audio.playbackRate = rate;
    this.update({ rate });
  }
  setRepeat(value: boolean | 1 | 2 | 5 | "infinite") {
    const repeatCount =
      value === true ? "infinite" : value === false ? 1 : value;
    if (this.state.repeatCount === repeatCount) return;
    this.pass = 1;
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    this.update({ repeating: repeatCount !== 1, repeatCount, waiting: false });
    this.armIntensive();
  }
  setIntensive(enabled: boolean) {
    this.continuingTail = false;
    this.awaitingBoundarySeekMs = null;
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    if (enabled) this.setRepeat(false);
    this.update({ intensive: enabled, waiting: false });
    this.armIntensive();
  }
  private async startAt(
    startMs: number,
    endMs?: number,
    slow = false,
    pass = 1,
  ) {
    if (startMs >= this.durationMs) throw Error(outsideAudio);
    this.pause();
    if (this.audio.prepareClipSeek) {
      const request = this.playRequest;
      try {
        await this.audio.prepareClipSeek(() => {
          // A paused device can still report the previous clip's end while
          // seeking. Arm the new boundary after the seek is acknowledged.
          if (request === this.playRequest) this.seekAudio(startMs, false);
        });
      } catch (error) {
        if (request === this.playRequest) throw error;
        return;
      }
      if (request !== this.playRequest) return;
    } else this.seekAudio(startMs, false);
    this.pass = pass;
    if (endMs === undefined) {
      this.armIntensive();
      if (
        this.audio.setPlaybackBoundary &&
        !this.audio.prepareClipSeek &&
        this.stopAt !== null
      )
        this.awaitingBoundarySeekMs = startMs;
      return this.play();
    }
    this.stopAt = Math.min(endMs, this.durationMs);
    if (!this.audio.prepareClipSeek) this.awaitingBoundarySeekMs = startMs;
    setPlaybackBoundary(this.audio, this.stopAt);
    this.waitingAfter = activeReadingIndex(this.sentences, startMs);
    if (slow) {
      this.restoreRate = this.state.rate;
      this.audio.playbackRate = Math.max(0.25, this.state.rate / 2);
    }
    await this.play();
  }
  async clip(startMs: number, endMs: number, slow = false) {
    if (endMs > startMs) await this.startAt(startMs, endMs, slow);
  }
  playFromTime(timeMs: number, pass = 1) {
    return this.startAt(timeMs, undefined, false, pass);
  }
  /** Start a selected passage and continue naturally into later passages.
   * Sentence mode still arms its normal stop boundary through seek(). */
  async playFromSentence(index: number) {
    const sentence = this.sentences[index];
    if (sentence?.startMs === undefined) return;
    await this.playFromTime(sentence.startMs);
  }
  async replay(slow = false, previous = false) {
    const time = this.positionMs;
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
    this.resumeReady = null;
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
