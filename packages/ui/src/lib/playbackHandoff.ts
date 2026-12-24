/** One active owner and at most one gesture-bound playback request per app. */
export class PlaybackHandoff {
  owner: HTMLAudioElement | null = null;
  recap: HTMLAudioElement | null = null;
  preparing?: { audio: HTMLAudioElement; cancel(): void };
  private pending?: { audio: HTMLAudioElement; cancel(): void };

  isSwitching(audio: HTMLAudioElement) {
    return this.pending?.audio === audio;
  }

  cancel(audio?: HTMLAudioElement) {
    if (this.preparing && (!audio || this.preparing.audio === audio)) {
      const loading = this.preparing;
      this.preparing = undefined;
      loading.cancel();
    }
    const pending = this.pending;
    if (!pending || (audio && pending.audio !== audio)) return;
    this.pending = undefined;
    pending.cancel();
  }

  playRecap() {
    this.cancel();
    if (this.owner && !this.owner.paused) this.owner.pause();
  }

  playEpisode() {
    this.cancel();
    if (this.recap && !this.recap.paused) this.recap.pause();
  }

  start(
    audio: HTMLAudioElement,
    complete: () => void,
    fail: (reason?: unknown) => void,
  ) {
    this.playEpisode();
    const request = {
      audio,
      cancel() {
        audio.pause();
        fail();
      },
    };
    this.pending = request;
    if (this.owner && !this.owner.paused) this.owner.pause();
    // Keep this call in the click stack. Waiting for metadata loses Safari's
    // user activation. The old player stays mounted until playback succeeds.
    void audio.play().then(
      () => {
        if (this.pending !== request) return;
        this.pending = undefined;
        if (audio.paused || audio.ended) fail();
        else complete();
      },
      (reason: unknown) => {
        if (this.pending !== request) return;
        this.pending = undefined;
        fail(reason);
      },
    );
  }
}

export function playbackFailure(reason: unknown): string | null {
  if (!reason) return null;
  const name =
    typeof reason === "object" && "name" in reason ? reason.name : "";
  if (name === "AbortError") return null;
  if (name === "NotAllowedError") return "Tap Play to start this episode.";
  return "Playback failed. Check the audio and try again.";
}
