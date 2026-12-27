package com.savilanguages.mobile;
final class WhisperNative {
  static { System.loadLibrary("savi_transcription"); }
  static native void prepare();
  static native void cancel();
  static native byte[] run(String model, String audio, String language);
}
