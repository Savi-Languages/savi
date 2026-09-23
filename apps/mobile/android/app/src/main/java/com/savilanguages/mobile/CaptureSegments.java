package com.savilanguages.mobile;

import java.io.File;
import java.io.IOException;
import java.util.UUID;

/** One recording worker, one consent session, independently recoverable WAV parts. */
final class CaptureSegments {
  static final long SESSION_MS = 4 * 60 * 60 * 1000L;
  static final long SESSION_BYTES = SESSION_MS * CaptureWavWriter.RATE * 2 / 1000;
  interface PartFactory { CaptureWavWriter open(File file, int limit) throws IOException; }
  final String sessionId = UUID.randomUUID().toString();
  private final CaptureStore store;
  private final int partBytes;
  private final long sessionLimit;
  private final PartFactory factory;
  private volatile String currentId = "";
  private CaptureWavWriter writer;
  private int partNumber;
  private long written;
  private boolean finished;

  CaptureSegments(CaptureStore store, int partBytes, long sessionLimit) {
    this(store, partBytes, sessionLimit, (file, limit) -> {
      if (file.getParentFile().getUsableSpace() < limit + 16 * 1024 * 1024L)
        throw new IOException("Not enough device storage for another recording part");
      return new CaptureWavWriter(file, limit);
    });
  }

  CaptureSegments(CaptureStore store, int partBytes, long sessionLimit, PartFactory factory) {
    if (partBytes <= 0 || partBytes > CaptureStore.MAX_BYTES || partBytes % 2 != 0
        || sessionLimit <= 0 || sessionLimit > SESSION_BYTES || sessionLimit % 2 != 0)
      throw new IllegalArgumentException("Invalid recording limits");
    this.store = store; this.partBytes = partBytes; this.sessionLimit = sessionLimit; this.factory = factory;
  }

  String currentId() { return currentId; }
  long durationMs() { return written * 1000 / (CaptureWavWriter.RATE * 2); }
  boolean full() { return written >= sessionLimit; }

  int write(short[] samples, int count) throws IOException {
    if (count < 0 || count > samples.length) throw new IllegalArgumentException("Invalid sample count");
    if (finished) throw new IOException("Recording has ended");
    int offset = 0;
    while (offset < count && !full()) {
      if (writer == null) {
        // Publish the guard before the metadata can become visible to the plugin.
        currentId = UUID.randomUUID().toString();
        store.createPart(currentId, sessionId, ++partNumber);
        writer = factory.open(store.audio(currentId), partBytes);
      }
      int accepted = writer.write(samples, offset, (int) Math.min(count - offset, (sessionLimit - written) / 2));
      written += accepted * 2L;
      offset += accepted;
      if (writer.full() || full()) closePart("");
    }
    return offset;
  }

  private void closePart(String error) throws IOException {
    if (currentId.isEmpty()) return;
    if (writer != null) writer.finish();
    store.finish(currentId, writer == null ? 0 : writer.durationMs(), writer != null && writer.hasAudibleAudio(), error);
    writer = null;
    currentId = "";
  }

  void finish(String error) throws IOException {
    if (finished) return;
    try { closePart(error); }
    finally { finished = true; }
  }
}
