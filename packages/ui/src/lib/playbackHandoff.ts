type OwnerClock = { key: string; read(): number | undefined };

/** Coordinates the persistent player, a preview, and the Synthesis recap. */
export class PlaybackHandoff {
  private stopOwner?: () => void;
  private clock?: OwnerClock;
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

  registerOwner(stop: () => void, clock?: OwnerClock): () => void {
    this.stopOwner = stop;
    this.clock = clock;
    return () => {
      if (this.stopOwner !== stop) return;
      this.stopOwner = undefined;
      this.clock = undefined;
    };
  }

  positionFor(key: string) {
    return this.clock?.key === key ? this.clock.read() : undefined;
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
