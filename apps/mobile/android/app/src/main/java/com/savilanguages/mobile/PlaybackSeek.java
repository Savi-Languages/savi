package com.savilanguages.mobile;

import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;

/** Where a seek actually lands.
 *
 *  Savi captures are fragmented MP4 with no mehd box, so ExoPlayer reports
 *  C.TIME_UNSET — a large NEGATIVE sentinel — as their duration, forever.
 *  Clamping a target against max(0, TIME_UNSET) collapsed every seek to 0, so
 *  dragging the seek bar in a 22-minute episode restarted it. */
@UnstableApi
final class PlaybackSeek {
  /** @param duration what the engine reports, which may be C.TIME_UNSET. */
  static long target(long position, long duration) {
    long target = Math.max(0, position);
    if (duration != C.TIME_UNSET && duration > 0) target = Math.min(target, duration);
    return target;
  }

  // A resumed mix has two starts. Its initial cursor can be anywhere
  // inside the original cue. Rewinding may return to the first sample.
  static long target(long position, long duration, long mixStart, long end) {
    long target = target(position, duration);
    if (mixStart < 0 || end <= mixStart) return target;
    return Math.max(mixStart, Math.min(target, end - 1));
  }
}
