import { ReadingPassages } from "./readingPassages";
import { ReadingMediaPosition, type ReaderAudio } from "./readingMediaPosition";
import { ReadingAudioEvents } from "./readingAudioEvents";
import { sentenceWindow } from "@savi/shared/sentence-playback";
import { setPlaybackBoundary } from "./playbackBoundary";
import { activeReadingIndex, type ReadingSentence } from "./reading";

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
  private readonly mediaPosition: ReadingMediaPosition;
  private readonly audioEvents: ReadingAudioEvents;
  private readonly passages: ReadingPassages;

  private stopAt: number | null = null;
  private readonly catalogDurationMs: number;

  private awaitingBoundarySeekMs: number | null = null;

  private continuingTail = false;
  private settling: { seconds: number; retries: number } | null = null;
  private stoppedAtBoundary = false;
  private waitingAfter = -1;
  private explicitClip = false;
  private restoreRate: number | null = null;

  constructor(
    readonly audio: ReaderAudio,
    readonly sentences: ReadingSentence[],
    private hold: () => () => void = () => () => {},
    initialMs = 0,
    private onEpisodeEnded?: () => void,
    dialogue?: readonly number[],
  ) {
    this.catalogDurationMs = sentences.reduce(
      (duration, sentence) => Math.max(duration, sentence.endMs ?? 0),
      0,
    );
    this.mediaPosition = new ReadingMediaPosition(audio);
    this.passages = new ReadingPassages(sentences, dialogue);
    this.audioEvents = new ReadingAudioEvents(audio, {
      hold: () => this.hold(),
      tick: this.tick,
      onPlaying: () => this.update({ error: "" }),
      onEnded: () => {
        // Native sentence boundaries can surface as `ended`; those still have a
        // stop boundary armed and must never advance the episode.
        const stoppedAtBoundary =
          this.stopAt !== null || this.stoppedAtBoundary;
        this.audioEvents.releaseAudio();
        this.restore();
        this.tick();
        if (!stoppedAtBoundary && this.audio.ended) this.onEpisodeEnded?.();
      },
      onSeeked: () => {
        const stop = this.settling;
        if (stop && !audio.seeking && audio.paused) {
          if (
            Math.abs(audio.currentTime - stop.seconds) <= 0.05 ||
            !stop.retries
          )
            this.settling = null;
          else {
            stop.retries--;
            audio.currentTime = stop.seconds;
          }
        }
        this.tick();
      },
      onError: () => {
        this.restore();
        this.update({
          playing: false,
          error:
            audio.error?.code === 4
              ? unsupportedAudio
              : "Audio could not load. Try playing it again.",
        });
      },
    });
    if (initialMs) this.restorePosition(initialMs);
    else this.tick();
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
    return this.mediaPosition.durationMs;
  }
  private get positionMs() {
    return this.mediaPosition.positionMs;
  }

  recentPassage(time: number) {
    return this.passages.recent(time);
  }
  hasNextPassage(after: number) {
    return this.passages.next(after, this.durationMs) >= 0;
  }
  private armIntensive() {
    this.explicitClip = false;
    if ((!this.state.intensive && !this.state.repeating) || this.continuingTail)
      return;
    const last = this.state.repeating && this.pass === this.state.repeatCount;
    const stop = this.passages.stopAfter(
      this.positionMs,
      this.durationMs,
      last,
    );
    this.stopAt = stop?.endMs ?? null;
    if (stop) this.waitingAfter = stop.index;
    setPlaybackBoundary(this.audio, this.stopAt);
  }
  get positionRestored() {
    return this.mediaPosition.restored;
  }
  get checkpointPositionMs() {
    return this.mediaPosition.checkpointPosition(this.state.timeMs);
  }
  resumeAt(ms: number, ready: () => void) {
    this.mediaPosition.stageResume(ms, ready);
    this.restorePosition(ms);
  }
  restorePosition(ms: number) {
    this.settling = null;
    this.mediaPosition.restorePosition(ms);
    this.tick();
  }
  private resumeIfReady() {
    if (!this.mediaPosition.resumeIfReady((error) => this.update({ error })))
      return;
    this.stoppedAtBoundary = false;
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    this.update({ waiting: false, timeMs: Math.round(this.positionMs) });
    this.armIntensive();
  }

  tick = (observedMediaState = false) => {
    if (this.mediaPosition.startOutsideAudio()) {
      this.mediaPosition.clearPendingSeek();
      this.awaitingBoundarySeekMs = null;
      this.stopAt = null;
      setPlaybackBoundary(this.audio, null);
      this.pause();
      this.update({ error: outsideAudio });
      return;
    }
    if (this.mediaPosition.applyPendingSeek() && this.stopAt === null)
      this.armIntensive();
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
      this.mediaPosition.restored &&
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
        this.mediaPosition.setPosition(stopSeconds * 1000);
      }
      this.restore();
      if (
        repeat &&
        loop?.startMs !== undefined &&
        loop.endMs !== undefined &&
        loop.startMs < stopSeconds * 1000
      ) {
        const { index, pass } = this.passages.repeatAfter(
          this.waitingAfter,
          this.durationMs,
          this.pass,
          this.state.repeatCount,
        );
        if (index >= 0)
          void this.playFromSentence(index, pass).catch(() =>
            this.setRepeat(false),
          );
        return;
      }
      this.update({ waiting: this.state.intensive });
    }
    const active =
      this.state.waiting || (this.explicitClip && this.stopAt !== null)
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
    this.mediaPosition.finishRestore();
  };
  async play() {
    this.settling = null;
    const request = ++this.playRequest;
    this.mediaPosition.retryResume();
    if (this.state.waiting) {
      const next = this.passages.next(this.waitingAfter, this.durationMs);
      this.update({ waiting: false });
      if (next >= 0)
        this.mediaPosition.setPosition(
          this.passages.playback(next, this.durationMs).startMs,
        );
      else if (this.audio.ended || this.positionMs >= this.durationMs) return;
      else this.continuingTail = true;
    } else if (
      this.mediaPosition.hasEndPosition ||
      this.positionMs >= this.durationMs
    ) {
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
      this.audioEvents.releaseAudio();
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
    this.mediaPosition.expectStart(ms);
  }
  private seekPosition(target: number, arm = true) {
    this.pass = 1;
    this.settling = null;
    const restoring = !this.positionRestored;
    this.mediaPosition.clearResume();
    this.stoppedAtBoundary = false;
    this.continuingTail = false;
    this.mediaPosition.clearExpectedStart();
    this.awaitingBoundarySeekMs = null;
    this.mediaPosition.clearEndPosition();
    this.restore();
    this.stopAt = null;
    setPlaybackBoundary(this.audio, null);
    this.update({
      waiting: false,
      displayActive: -1,
      ...(restoring ? { error: "" } : {}),
    });
    this.mediaPosition.seek(target);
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
    cueMs = startMs,
  ) {
    if (cueMs >= this.durationMs) throw Error(outsideAudio);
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
    this.explicitClip = true;
    if (!this.audio.prepareClipSeek) this.awaitingBoundarySeekMs = startMs;
    setPlaybackBoundary(this.audio, this.stopAt);
    this.waitingAfter = activeReadingIndex(this.sentences, cueMs);
    if (slow) {
      this.restoreRate = this.state.rate;
      this.audio.playbackRate = Math.max(0.25, this.state.rate / 2);
    }
    await this.play();
  }
  async clip(startMs: number, endMs: number, slow = false) {
    if (endMs > startMs) await this.startAt(startMs, endMs, slow);
  }
  async sentenceClip(start: number, end: number, slow = false) {
    if (end <= start) return;
    const span = sentenceWindow(start, end, this.durationMs);
    await this.startAt(span.startMs, span.endMs, slow, 1, start);
  }
  playFromTime(timeMs: number, pass = 1) {
    return this.startAt(timeMs, undefined, false, pass);
  }
  /** Start a selected passage and continue naturally into later passages.
   * Sentence mode still arms its normal stop boundary through seek(). */
  async playFromSentence(index: number, pass = 1) {
    const sentence = this.sentences[index];
    if (sentence?.startMs === undefined) return;
    const { startMs } = this.passages.playback(index, this.durationMs);
    await this.startAt(startMs, undefined, false, pass, sentence.startMs);
  }
  async replay(slow = false, previous = false) {
    const time = this.positionMs;
    const i = this.passages.replayIndex(
      time,
      this.state.waiting || (this.explicitClip && this.stopAt !== null)
        ? this.waitingAfter
        : undefined,
      previous,
      this.durationMs,
    );
    if (i < 0) {
      this.seek(time - 10000);
      await this.play();
      return;
    }
    const s = this.sentences[i];
    await this.sentenceClip(s.startMs!, s.endMs!, slow);
  }
  setSleep(minutes: number | null) {
    this.update({ sleepUntil: this.audioEvents.setSleep(minutes) });
  }
  dispose() {
    this.mediaPosition.cancelRestore();
    this.settling = null;
    setPlaybackBoundary(this.audio, null);
    this.audio.setSleepDeadline?.(null);
    this.pause();
    this.audioEvents.stopPolling();
    this.audioEvents.clearSleep();
    this.audioEvents.dispose();
    this.listeners.clear();
  }
}
