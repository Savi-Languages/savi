package com.savilanguages.mobile;

final class PlaybackCheckpoint {
  static final String PREFERENCES = "savi-playback-checkpoints";
  private static final long RESUME_GUARD_MS = 3_000;

  private PlaybackCheckpoint() {}

  static String key(String owner, String episodeId) {
    String safeOwner = owner == null ? "" : owner;
    String safeEpisode = episodeId == null ? "" : episodeId;
    return "position:" + safeOwner.length() + ":" + safeOwner + safeEpisode;
  }

  static boolean validIdentity(String owner, String episodeId) {
    return owner != null && !owner.isEmpty() && episodeId != null && !episodeId.isEmpty();
  }

  /** Checkpoint positions are account-private even though they contain no
   * transcript text. Never let a caller choose another stored account key. */
  static boolean canRead(String selectedOwner, String requestedOwner) {
    return selectedOwner != null && !selectedOwner.isEmpty()
        && selectedOwner.equals(requestedOwner);
  }

  static long position(long positionMs, long durationMs, boolean ended) {
    long safe = Math.max(0, positionMs);
    if (ended || safe < RESUME_GUARD_MS) return 0;
    if (durationMs > 0 && safe >= Math.max(0, durationMs - RESUME_GUARD_MS)) return 0;
    return safe;
  }
}
