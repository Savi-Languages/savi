/** Coordinates the persistent player, a preview, and the Synthesis recap. */
export class PlaybackHandoff {
  private stopOwner?: () => void;
  recap: HTMLAudioElement | null = null;
  private pending?: { cancel(): void };

  get busy() {
    return this.pending !== undefined;
  }

  track(cancel: () => void): () => boolean {
    this.cancel();
    const request = { cancel };
    this.pending = request;
    return () => {
      if (this.pending !== request) return false;
      this.pending = undefined;
      return true;
    };
  }

  cancel() {
    const request = this.pending;
    this.pending = undefined;
    request?.cancel();
  }

  registerOwner(stop: () => void): () => void {
    this.stopOwner = stop;
    return () => {
      if (this.stopOwner === stop) this.stopOwner = undefined;
    };
  }

  playRecap() {
    this.cancel();
    this.pauseOwner();
  }

  playEpisode() {
    this.cancel();
    if (this.recap && !this.recap.paused) this.recap.pause();
  }

  pauseOwner() {
    this.stopOwner?.();
  }
}

export function playbackErrorName(error: unknown): unknown {
  return error && typeof error === "object" && "name" in error
    ? error.name
    : undefined;
}

export function wasInterrupted(error: unknown): boolean {
  return playbackErrorName(error) === "AbortError";
}
