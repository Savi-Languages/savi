import { player, type State } from "./bridge";

/** Map native clock snapshots to the media events consumed by the UI. */
export abstract class NativeMediaClock extends EventTarget {
  id = crypto.randomUUID();
  private position = 0;
  private speed = 1;
  protected boundary: number | undefined;
  protected sleepDeadline: number | null = null;
  duration = 0;
  paused = true;
  ended = false;
  protected lastNativeEnded = false;
  protected stateRevision = 0;
  readyState = 0;
  error: { code: number; message: string } | null = null;
  diagnostic = "";
  private everPlayed = false;
  protected lastSeek = Promise.resolve();
  protected resolveReady: (() => void) | null = null;
  protected rejectReady: ((error: Error) => void) | null = null;

  get currentTime() {
    return this.position;
  }
  set currentTime(value: number) {
    this.stateRevision++;
    this.position = value;
    this.ended = false;
    this.lastSeek = player.seek({ id: this.id, position: value });
    void this.lastSeek.catch(() => {
      // Play and clip preparation await the original seek for recovery.
    });
  }
  get playbackRate() {
    return this.speed;
  }
  set playbackRate(value: number) {
    this.speed = value;
    void player.rate({ id: this.id, value }).catch(() => {
      // Load reapplies the requested rate when the service is ready.
    });
  }
  get played() {
    return {
      length: this.everPlayed ? 1 : 0,
      start: () => 0,
      end: () => this.position,
    } as TimeRanges;
  }

  setPlaybackBoundary(endMs: number | null) {
    this.boundary = endMs ?? undefined;
    void player.boundary({ id: this.id, endMs: endMs ?? -1 }).catch(() => {
      // Load includes the boundary if no native player is active yet.
    });
  }
  setSleepDeadline(epochMs: number | null) {
    this.sleepDeadline = epochMs;
    void player.sleep({ id: this.id, deadline: epochMs ?? -1 }).catch(() => {
      // A future load reapplies any deadline that is still active.
    });
  }

  protected publishClock(s: State, adoptedTrack: boolean) {
    if (
      !adoptedTrack &&
      s.ended &&
      this.lastNativeEnded &&
      !this.ended &&
      !s.error
    )
      return;
    const previousPosition = this.position;
    const wasReady = this.readyState > 0;
    const wasPaused = this.paused;
    const wasEnded = this.lastNativeEnded && !adoptedTrack;
    this.lastNativeEnded = s.ended;
    this.position = s.position;
    this.duration = s.duration;
    this.paused = !s.playing;
    this.ended = s.ended;
    this.readyState = s.ready ? 4 : 0;
    // A trackchange listener represents the newly adopted source. Publish it
    // only after its native clock/duration/play state have been copied so the
    // React handoff cannot observe the completed episode's final timestamp.
    if (adoptedTrack) this.dispatchEvent(new Event("trackchange"));
    if (s.error) {
      this.diagnostic = s.error;
      this.rejectReady?.(new Error(s.error));
      this.error = { code: 3, message: s.error };
      this.dispatchEvent(new Event("error"));
      return;
    }
    if (!wasReady && s.ready) {
      this.resolveReady?.();
      this.dispatchEvent(new Event("loadedmetadata"));
    }
    if (wasPaused && s.playing) {
      this.everPlayed = true;
      this.dispatchEvent(new Event("play"));
      this.dispatchEvent(new Event("playing"));
    }
    if (!wasPaused && !s.playing) this.dispatchEvent(new Event("pause"));
    // Native pause/status acknowledgements can repeat the same clock.
    // Re-emitting timeupdate made clip-boundary consumers pause again,
    // producing an unbounded pause -> state -> timeupdate feedback loop.
    if (this.position !== previousPosition || adoptedTrack)
      this.dispatchEvent(new Event("timeupdate"));
    // A single status read can cover two endings. The retiring view owns
    // trackchange, and the next view will see its own EOF on adoption.
    if (!adoptedTrack && s.ended && !wasEnded)
      this.dispatchEvent(new Event("ended"));
  }
}
