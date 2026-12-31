package com.savilanguages.mobile;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URI;

/** Private display metadata. Never used to name a file in the staging area. */
final class InboxSource {
  final String name;
  final long capturedAt;

  InboxSource(String label, long capturedAt) {
    this.name = displayName(label);
    this.capturedAt = capturedAt;
  }

  private static String displayName(String label) {
    if (label == null || label.length() > 2048) return "";
    String value = label.trim();
    if (value.matches("(?i)^https?://.*")) {
      try {
        value = URI.create(value).getHost();
      } catch (IllegalArgumentException e) {
        return "";
      }
    }
    if (value == null || value.length() > 240 ||
        value.matches(".*[\\\\/:?#].*") ||
        value.matches("(?s).*[\\p{Cc}\\p{Cf}].*")) return "";
    return value;
  }

  static File metadata(File file) {
    return new File(file.getPath() + ".source");
  }

  void write(File file) throws IOException {
    try (FileOutputStream bytes = new FileOutputStream(metadata(file));
         DataOutputStream out = new DataOutputStream(bytes)) {
      out.writeLong(capturedAt);
      out.writeUTF(name);
      bytes.getFD().sync();
    }
  }

  static InboxSource read(File file) {
    File source = metadata(file);
    if (!source.isFile() || source.length() > 1024) return null;
    try (DataInputStream input =
        new DataInputStream(new FileInputStream(source))) {
      long at = input.readLong();
      String name = input.readUTF();
      if (at <= 0 || input.read() != -1) return null;
      return new InboxSource(name, at);
    } catch (IOException error) {
      // Legacy or damaged metadata must never block review or removal.
      return null;
    }
  }
}
