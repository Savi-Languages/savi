import { wasInterrupted } from "./playbackHandoff";

/** Native playback can stop at an exact millisecond while the WebView is
 * suspended. Browsers use the same contract through tick(). */
type BoundaryAudio = HTMLAudioElement & {
  setPlaybackBoundary?: (ms: number | null) => void;
};

export class SentencePreview {
  private stopAtMs: number | null = null;
  private awaitingStartMs: number | null = null;
  private stoppedAtBoundary = false;
  private generation = 0;
  private progress?: {
    startMs: number;
    notify: () => void;
    pending: boolean;
    reachedEnd: boolean;
  };

  constructor(readonly audio: BoundaryAudio) {}

  isActive(): boolean {
    return this.stopAtMs !== null;
  }

  async play(
    startMs: number,
    endMs: number,
    onProgress?: () => void,
  ): Promise<void> {
    if (endMs <= startMs) return;
    this.audio.pause();
    this.cancel();
    const request = this.generation;
    this.audio.currentTime = startMs / 1000;
    this.stopAtMs = endMs;
    this.awaitingStartMs = startMs;
    this.audio.setPlaybackBoundary?.(endMs);
    const progress = onProgress
      ? { startMs, notify: onProgress, pending: true, reachedEnd: false }
      : undefined;
    // A browser can deliver real time updates before play() settles.
    // Native positions must still wait for the post-seek bridge update.
    if (!this.audio.setPlaybackBoundary) this.progress = progress;
    try {
      await this.audio.play();
      if (request !== this.generation) return;
    } catch (error) {
      if (request !== this.generation) return;
      // finish() pauses at the boundary. WebKit can reject a still-pending
      // play() for that pause even after the live clock crossed the cue.
      if (
        !progress?.reachedEnd ||
        !this.stoppedAtBoundary ||
        !wasInterrupted(error) ||
        this.audio.error
      ) {
        this.cancel();
        throw error;
      }
    }
    if (!this.audio.setPlaybackBoundary) this.awaitingStartMs = null;
    if (progress?.reachedEnd) {
      progress.notify();
    } else if (progress && this.stopAtMs !== null) {
      progress.pending = false;
      this.progress = progress;
      this.checkProgress(this.audio.currentTime * 1000);
    }
  }

  private checkProgress(timeMs: number, clockTick = false) {
    // play() may resolve while the decoder is still stalled at the seek.
    // Sample before finish() writes the stop position into the audio clock.
    // A browser timeupdate can arrive one frame interval past the cue.
    // Allow up to one 4 Hz sample on a live clock, never a native snapshot
    // or the initial play resolution. Only the in-cue portion can count.
    const lateMs = clockTick && !this.audio.setPlaybackBoundary ? 250 : 0;
    if (
      this.progress &&
      this.awaitingStartMs === null &&
      this.stopAtMs !== null &&
      !this.audio.paused &&
      !this.audio.ended &&
      !this.audio.seeking &&
      Math.min(timeMs, this.stopAtMs) > this.progress.startMs + 10 &&
      timeMs <= this.stopAtMs + lateMs
    ) {
      if (this.progress.pending) {
        // Only keep a live crossing before our own stop. A correction seek
        // or an interrupted request cannot make a cue answerable.
        this.progress.reachedEnd = timeMs >= this.stopAtMs;
        return;
      }
      const { notify } = this.progress;
      this.progress = undefined;
      notify();
    }
  }

  tick(observedMediaState = false): void {
    const timeMs = this.audio.currentTime * 1000;
    if (
      this.awaitingStartMs !== null &&
      observedMediaState &&
      !this.audio.paused &&
      !this.audio.ended &&
      timeMs >= Math.max(0, this.awaitingStartMs - 100) &&
      timeMs <= this.awaitingStartMs + 1000
    ) {
      this.awaitingStartMs = null;
    }
    this.checkProgress(timeMs, true);
    if (
      this.stopAtMs !== null &&
      this.awaitingStartMs === null &&
      timeMs >= this.stopAtMs
    ) {
      this.finish(this.stopAtMs);
    }
  }

  /** Returns true when an `ended` event belongs to a sentence boundary rather
   * than the recording. The marker survives repeated native state snapshots
   * until an explicit seek or normal play cancels it. */
  consumeEnded(): boolean {
    if (this.stopAtMs === null && !this.stoppedAtBoundary) return false;
    if (this.stopAtMs !== null) this.finish(this.stopAtMs);
    return true;
  }

  observePlay(): void {
    if (this.stopAtMs === null) this.stoppedAtBoundary = false;
  }

  cancel(): void {
    this.generation++;
    this.progress = undefined;
    this.stopAtMs = null;
    this.awaitingStartMs = null;
    this.stoppedAtBoundary = false;
    this.audio.setPlaybackBoundary?.(null);
  }

  private finish(endMs: number): void {
    this.progress = undefined;
    this.stoppedAtBoundary = true;
    this.stopAtMs = null;
    this.awaitingStartMs = null;
    this.audio.setPlaybackBoundary?.(null);
    this.audio.pause();
    this.audio.currentTime = endMs / 1000;
  }
}
