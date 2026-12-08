type BoundedAudio = HTMLAudioElement & {
  setPlaybackBoundary?: (ms: number | null) => void;
};

const tracks = new WeakMap<
  HTMLAudioElement,
  { track: TextTrack; cue?: VTTCue }
>();

/** Stop on the media clock even when rendering delays JS clock samples. */
export function setPlaybackBoundary(audio: BoundedAudio, endMs: number | null) {
  if (audio.setPlaybackBoundary) {
    audio.setPlaybackBoundary(endMs);
    return;
  }
  let state = tracks.get(audio);
  if (state?.cue) {
    state.cue.track?.removeCue(state.cue);
    state.cue = undefined;
  }
  if (endMs === null || !(endMs > 0) || !Number.isFinite(endMs)) return;
  if (typeof VTTCue === "undefined" || !audio.addTextTrack) return;
  try {
    if (!state) {
      state = { track: audio.addTextTrack("metadata") };
      tracks.set(audio, state);
    }
    state.track.mode = "hidden";
    const cue = new VTTCue(0, endMs / 1000, "");
    cue.pauseOnExit = true;
    state.track.addCue(cue);
    state.cue = cue;
  } catch {
    // A host without cue playback still has the player's clock checks.
  }
}
