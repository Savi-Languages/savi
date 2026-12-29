export type ReaderAudio = HTMLAudioElement & {
  prepareClipSeek?: (seek: () => void) => Promise<void>;
  setPlaybackBoundary?: (ms: number | null) => void;
  setSleepDeadline?: (ms: number | null) => void;
};

export class ReadingMediaPosition {
  private resumeMs: number | null = null;
  private resumeAttempts = 0;
  private resumeSeekAt = 0;
  private pendingSeek: { target: number; landed: boolean } | null = null;
  private resumeReady: (() => void) | null = null;
  private primedStream = false;
  private pendingStartMs: number | null = null;
  private endMs: number | null = null;
  constructor(private readonly audio: ReaderAudio) {}

  get durationMs() {
    const seconds = this.audio.duration;
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Infinity;
  }
  get positionMs() {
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
  setPosition(ms: number) {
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
  get restored() {
    return this.resumeMs === null && this.pendingSeek === null;
  }
  get hasEndPosition() {
    return this.endMs !== null;
  }
  checkpointPosition(timeMs: number) {
    // A timeline seek can be saved before the decoder is ready. Preserve
    // the existing checkpoint while restoring it or validating a passage.
    if (this.resumeMs !== null || this.pendingStartMs !== null) return;
    return this.pendingSeek ? Math.round(this.pendingSeek.target) : timeMs;
  }
  stageResume(ms: number, ready: () => void) {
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
  }
  restorePosition(ms: number) {
    this.pendingSeek = null;
    this.resumeMs = Math.max(0, ms);
    this.resumeAttempts = 0;
  }
  resumeIfReady(reportError: (message: string) => void): boolean {
    if (this.resumeMs === null || !this.audio.readyState) return false;
    const { duration, seekable } = this.audio;
    let target = this.resumeMs / 1000;
    if (target > 0) {
      if (!(duration > 0)) return false;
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
          return false;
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
        if (!available) return false;
      }
    }
    // WebKit can expose the requested clock immediately and then complete
    // the first seek at zero as playback starts. Keep the saved position
    // pending until the decoder has actually settled near the target.
    if (this.audio.seeking) return false;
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
        reportError(
          "Couldn’t resume here. Tap Play to retry or " +
            "choose a time on the timeline.",
        );
        return false;
      }
      this.resumeAttempts++;
      this.resumeSeekAt = performance.now();
      this.setPosition(target * 1000);
      if (
        this.endMs === null &&
        (this.audio.seeking ||
          Math.abs(this.audio.currentTime - target) > 0.125)
      )
        return false;
    }
    this.resumeMs = null;
    this.primedStream = false;
    return true;
  }

  applyPendingSeek(): boolean {
    const seek = this.pendingSeek;
    if (!seek || this.audio.readyState === 0) return false;
    this.pendingSeek = null;
    const target = Math.min(seek.target, this.durationMs);
    const delta = this.audio.currentTime * 1000 - target;
    const advancing =
      this.streamedAudio && seek.landed && !this.audio.paused && delta > 0;
    if (!advancing && Math.abs(delta) > 50) this.setPosition(target);
    return true;
  }

  clearPendingSeek() {
    this.pendingSeek = null;
  }
  clearResume() {
    this.resumeMs = null;
    this.primedStream = false;
  }
  clearEndPosition() {
    this.endMs = null;
  }
  expectStart(ms: number) {
    if (!Number.isFinite(this.durationMs)) this.pendingStartMs = ms;
  }
  clearExpectedStart() {
    this.pendingStartMs = null;
  }
  startOutsideAudio(): boolean {
    if (
      this.pendingStartMs !== null &&
      this.audio.readyState > 0 &&
      Number.isFinite(this.durationMs)
    ) {
      const start = this.pendingStartMs;
      this.pendingStartMs = null;
      return start >= this.durationMs;
    }
    return false;
  }
  retryResume() {
    if (this.resumeMs !== null && this.resumeAttempts >= 3)
      this.resumeAttempts = 0;
  }
  finishRestore() {
    if (this.restored && this.resumeReady) {
      const ready = this.resumeReady;
      this.resumeReady = null;
      ready();
    }
  }
  cancelRestore() {
    this.resumeReady = null;
  }
  seek(target: number) {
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
  }
}
