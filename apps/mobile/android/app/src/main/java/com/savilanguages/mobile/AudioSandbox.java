package com.savilanguages.mobile;

import java.io.File;
import java.io.IOException;

/** Compare canonical paths on both sides: Android may expose aliases for dataDir. */
final class AudioSandbox {
  static File resolve(String rootPath, String path) throws IOException {
    File root = new File(rootPath).getCanonicalFile();
    File file = new File(path).getCanonicalFile();
    if (!file.getPath().startsWith(root.getPath() + File.separator)) {
      throw new IOException("Recording is outside this app");
    }
    return file;
  }
}
