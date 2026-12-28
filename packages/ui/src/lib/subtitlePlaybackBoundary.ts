export type BoundaryAudio = Pick<
  HTMLAudioElement,
  "currentTime" | "ended" | "pause"
> & {
  readonly seekable?: TimeRanges;
  setPlaybackBoundary?: (endMs: number | null) => void;
};

/**
 * Owns the one-shot boundary used while the definition sheet is open and by
 * its subtitle replay button. Native playback can enforce it while the WebView
 * is suspended; HTML audio is stopped by `stopIfReached` from the player's
 * normal sample loop.
 */
export class SubtitlePlaybackBoundary {
  private endMs: number | null = null;
  private pendingStop: BoundaryAudio | null = null;
  // Native bridges may publish the same ended=true boundary state more than
  // once. Retain the completed boundary until real playback resumes so every
  // copy is consumed as a subtitle stop instead of episode completion.
  private stoppedAtMs: number | null = null;

  // A lookup on an earlier line should pause here, never seek backwards.
  armForDefinition(audio: BoundaryAudio, endMs: number): void {
    if (audio.currentTime * 1000 > endMs) {
      this.clear(audio);
      audio.pause();
      return;
    }
    this.arm(audio, endMs);
  }

  arm(audio: BoundaryAudio, endMs: number): void {
    this.clear(audio);
    if (!Number.isFinite(endMs) || endMs < 0) return;
    this.endMs = endMs;
    audio.setPlaybackBoundary?.(endMs);
  }

  clear(audio: BoundaryAudio): void {
    if (this.endMs !== null) audio.setPlaybackBoundary?.(null);
    this.endMs = null;
    this.stoppedAtMs = null;
    this.pendingStop = null;
  }

  /** A confirmed play transition starts a new playback intent. */
  observePlay(): void {
    this.pendingStop = null;
    if (this.endMs === null) this.stoppedAtMs = null;
  }

  /**
   * Returns the exact line end when this sample reaches the active boundary.
   */
  stopIfReached(
    audio: BoundaryAudio,
    seek?: (endMs: number) => void,
  ): number | null {
    if (this.endMs === null || audio.currentTime * 1000 < this.endMs)
      return null;
    const endMs = this.endMs;
    // Android and iOS can surface a native clip boundary as `ended`. Leave it
    // armed until PlayerView's ended handler consumes it, so the event cannot
    // be mistaken for completion of the whole episode.
    if (audio.ended) return endMs;
    this.endMs = null;
    this.stoppedAtMs = endMs;
    if (!audio.setPlaybackBoundary) this.pendingStop = audio;
    audio.pause();
    audio.setPlaybackBoundary?.(null);
    // A late frame can leave the media clock past the subtitle. Correct it
    // only within a seekable range. A non-range response may restart at 0.
    if (
      !audio.setPlaybackBoundary &&
      seek &&
      audio.currentTime * 1000 > endMs
    ) {
      const ranges = audio.seekable;
      const end = endMs / 1000;
      for (let i = 0; ranges && i < ranges.length; i++) {
        if (ranges.start(i) <= end && end <= ranges.end(i)) {
          seek(endMs);
          break;
        }
      }
    }
    return endMs;
  }

  // WebKit can resolve the first seek while the decoder is still pausing
  // and publish a later clock. Recheck the settled event at most once.
  confirmPause(
    audio: BoundaryAudio & { paused: boolean; seeking: boolean },
    seek: (endMs: number) => void,
  ): void {
    if (audio !== this.pendingStop || audio.seeking) return;
    this.pendingStop = null;
    const target = this.stoppedAtMs;
    if (target === null || !audio.paused || audio.ended) return;
    const late = audio.currentTime * 1000 - target;
    if (late <= 10 || late > 250) return;
    const ranges = audio.seekable;
    for (let i = 0; ranges && i < ranges.length; i++) {
      if (ranges.start(i) <= target / 1000 && target / 1000 <= ranges.end(i)) {
        seek(target);
        return;
      }
    }
  }

  /**
   * Consume a native `ended` event without completing or advancing the episode.
   */
  finishEnded(audio: BoundaryAudio): number | null {
    if (this.endMs === null) return this.stoppedAtMs;
    const endMs = this.endMs;
    this.endMs = null;
    if (!audio.setPlaybackBoundary) {
      // Bad subtitle timestamps can extend beyond the actual media.
      // Let the player handle a real EOF. Never scrub an ended stream.
      if (audio.currentTime * 1000 < endMs) return null;
      this.stoppedAtMs = endMs;
      return endMs;
    }
    audio.setPlaybackBoundary(null);
    this.stoppedAtMs = endMs;
    // Seeking clears the native element's ended state, so the next ordinary
    // Play continues from this subtitle instead of restarting the episode.
    audio.currentTime = endMs / 1000;
    return endMs;
  }
}
