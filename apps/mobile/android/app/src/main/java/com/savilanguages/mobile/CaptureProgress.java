package com.savilanguages.mobile;

final class CaptureProgress {
  static final int PART_SECONDS =
      CaptureStore.MAX_BYTES / (CaptureWavWriter.RATE * 2);
  static final int PARTS = (int)(CaptureSegments.SESSION_MS / 1000 / PART_SECONDS);
  final int part;
  final int seconds;

  CaptureProgress(long elapsedMs) {
    long elapsed=Math.max(0,Math.min(elapsedMs,CaptureSegments.SESSION_MS))/1000;
    part=Math.min(PARTS,1+(int)(elapsed/PART_SECONDS));
    seconds=(int)(elapsed-(part-1)*PART_SECONDS);
  }

  String label() { return "Part "+part+" of "+PARTS; }
}
