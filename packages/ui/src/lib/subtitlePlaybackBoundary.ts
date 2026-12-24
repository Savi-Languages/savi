export type BoundaryAudio = Pick<
  HTMLAudioElement,
  "currentTime" | "ended" | "pause"
> & {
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
  // Native bridges may publish the same ended=true boundary state more than
  // once. Retain the completed boundary until real playback resumes so every
  // copy is consumed as a subtitle stop instead of episode completion.
  private stoppedAtMs: number | null = null;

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
  }

  /** A confirmed play transition starts a new playback intent. */
  observePlay(): void {
    if (this.endMs === null) this.stoppedAtMs = null;
  }

  /**
   * Returns the exact line end when this sample reaches the active boundary.
   */
  stopIfReached(audio: BoundaryAudio): number | null {
    if (this.endMs === null || audio.currentTime * 1000 < this.endMs)
      return null;
    const endMs = this.endMs;
    // Android and iOS can surface a native clip boundary as `ended`. Leave it
    // armed until PlayerView's ended handler consumes it, so the event cannot
    // be mistaken for completion of the whole episode.
    if (audio.ended) return endMs;
    audio.pause();
    // Do not seek a progressive HTML response after pausing: WebKit and
    // Chromium can reset a non-range response to zero. The sample loop runs
    // every animation frame, so its natural stop is already at the boundary.
    audio.setPlaybackBoundary?.(null);
    this.endMs = null;
    this.stoppedAtMs = endMs;
    return endMs;
  }

  /**
   * Consume a native `ended` event without completing or advancing the episode.
   */
  finishEnded(audio: BoundaryAudio): number | null {
    if (this.endMs === null) return this.stoppedAtMs;
    const endMs = this.endMs;
    audio.setPlaybackBoundary?.(null);
    this.endMs = null;
    this.stoppedAtMs = endMs;
    // Seeking clears the native element's ended state, so the next ordinary
    // Play continues from this subtitle instead of restarting the episode.
    audio.currentTime = endMs / 1000;
    return endMs;
  }
}
