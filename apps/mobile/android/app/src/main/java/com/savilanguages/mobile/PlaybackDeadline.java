package com.savilanguages.mobile;

final class PlaybackDeadline {
  static long read(Object value) {
    if (!(value instanceof Number)) return -1;
    Number number = (Number) value;
    return Double.isFinite(number.doubleValue()) ? number.longValue() : -1;
  }
}
