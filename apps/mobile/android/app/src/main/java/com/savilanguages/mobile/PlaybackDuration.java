package com.savilanguages.mobile;

/** Duration reported consistently to the reader and Android media session. */
final class PlaybackDuration {
  static long milliseconds(long engineDuration, long catalogDuration) {
    return engineDuration > 0 ? engineDuration : Math.max(0, catalogDuration);
  }
}
