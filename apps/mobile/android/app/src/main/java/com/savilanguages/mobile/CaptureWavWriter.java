package com.savilanguages.mobile;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/** Bounded, local mono 16 kHz PCM. Owned by a single recording worker. */
final class CaptureWavWriter {
  static final int RATE = 16000;
  static final int FIFTEEN_MINUTES = RATE * 2 * 60 * 15;
  private final File file;
  private final RandomAccessFile output;
  private final int limit;
  private int written;
  private int checkpoint = RATE * 2;
  private double energy;
  private boolean finished;
  private boolean discarded;

  CaptureWavWriter(File file, int maximumBytes) throws IOException {
    if (maximumBytes <= 0 || maximumBytes > FIFTEEN_MINUTES || maximumBytes % 2 != 0)
      throw new IllegalArgumentException("Invalid recording limit");
    this.file = file;
    limit = maximumBytes;
    output = new RandomAccessFile(file, "rw");
    try {
      output.setLength(0);
      header();
    } catch (IOException error) {
      output.close();
      throw error;
    }
  }

  int write(short[] samples, int count) throws IOException {
    return write(samples, 0, count);
  }

  int write(short[] samples, int offset, int count) throws IOException {
    if (finished || discarded) throw new IOException("Recording has ended");
    if (offset < 0 || count < 0 || offset > samples.length - count) throw new IllegalArgumentException("Invalid sample range");
    int accepted = Math.min(count, (limit - written) / 2);
    byte[] bytes = new byte[accepted * 2];
    for (int i = 0; i < accepted; i++) {
      bytes[i * 2] = (byte) samples[offset + i];
      bytes[i * 2 + 1] = (byte) (samples[offset + i] >> 8);
      double normalized = samples[offset + i] / 32768.0;
      energy += normalized * normalized;
    }
    output.write(bytes);
    written += bytes.length;
    // Keep a playable checkpoint if the process is interrupted. Finalization
    // includes every accepted sample; the live file is never offered for import.
    if (written >= checkpoint) {
      header();
      checkpoint = written + RATE * 2;
    }
    return accepted;
  }

  long durationMs() { return written * 1000L / (RATE * 2); }
  boolean full() { return written >= limit; }
  boolean hasAudibleAudio() { return written > 0 && Math.sqrt(energy / (written / 2)) >= 0.0001; }

  void finish() throws IOException {
    if (finished) return;
    if (discarded) throw new IOException("Recording was discarded");
    try {
      header();
      output.getFD().sync();
    } finally {
      output.close();
      finished = true;
    }
  }

  void discard() throws IOException {
    if (!finished && !discarded) output.close();
    discarded = true;
    if (file.exists() && !file.delete()) throw new IOException("Could not remove the recording");
  }

  private void header() throws IOException {
    ByteBuffer h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
    h.put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt(36 + written);
    h.put("WAVEfmt ".getBytes(StandardCharsets.US_ASCII)).putInt(16);
    h.putShort((short) 1).putShort((short) 1).putInt(RATE).putInt(RATE * 2);
    h.putShort((short) 2).putShort((short) 16);
    h.put("data".getBytes(StandardCharsets.US_ASCII)).putInt(written);
    output.seek(0);
    output.write(h.array());
    output.seek(44L + written);
  }
}
