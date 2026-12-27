package com.savilanguages.mobile;

import java.io.File;
import java.io.IOException;
import java.nio.file.Path;

/** Resolve existing media and its app directory through the same filesystem. */
final class AudioSandbox {
  static File resolve(String rootPath, String path) throws IOException {
    Path root = new File(rootPath).toPath().toRealPath();
    Path file = new File(path).toPath().toRealPath();
    if (file.equals(root) || !file.startsWith(root)) {
      throw new IOException("Recording is outside this app");
    }
    return file.toFile();
  }
}
