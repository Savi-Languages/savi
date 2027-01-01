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
  private progress?: { startMs: number; notify: () => void };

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
    try {
      await this.audio.play();
      if (request !== this.generation) return;
      // Browser seeks are synchronous. Native playback resolves play() before
      // its post-seek position crosses the bridge, so only browser playback
      // can safely disarm this guard here.
      if (!this.audio.setPlaybackBoundary) this.awaitingStartMs = null;
      if (onProgress && this.stopAtMs !== null) {
        this.progress = { startMs, notify: onProgress };
        this.checkProgress(this.audio.currentTime * 1000);
      }
    } catch (error) {
      if (request !== this.generation) return;
      this.cancel();
      throw error;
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
