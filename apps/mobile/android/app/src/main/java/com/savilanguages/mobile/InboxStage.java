package com.savilanguages.mobile;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

final class InboxStage {
  private static final Set<File> writing = new HashSet<>();
  private final InboxSession.Owner owner;
  private final File directory;
  static final int MAX_ITEMS = 30;
  static final int MIB = 1024 * 1024;

  InboxStage(File root, String owner) throws Exception {
    this(root, new InboxSession.Owner(owner));
  }

  InboxStage(File root, InboxSession.Owner owner) throws Exception {
    owner.check();
    this.owner = owner;
    byte[] digest = MessageDigest.getInstance("SHA-256")
        .digest(owner.id.getBytes(StandardCharsets.UTF_8));
    directory = new File(new File(root, "inbox"), hex(digest));
    if (!directory.isDirectory() && !directory.mkdirs() && !directory.isDirectory())
      throw new IOException();
    // List/remove can reopen this directory while the single inbox worker copies.
    // After process death the registry is empty and interrupted files are safe to reap.
    synchronized (writing) {
      File[] partials = directory.listFiles((dir, name) ->
          name.matches("[a-f0-9-]{36}\\.partial"));
      if (partials != null) {
        for (File file : partials) {
          if (!writing.contains(file)) file.delete();
        }
      }
      File[] sources = directory.listFiles((dir, name) ->
          name.endsWith(".source") && valid(name.substring(0, name.length() - 7)));
      if (sources != null) {
        for (File source : sources) {
          String path = source.getPath();
          if (!new File(path.substring(0, path.length() - 7)).exists())
            source.delete();
        }
      }
    }
  }

  private static String hex(byte[] digest) {
    StringBuilder key = new StringBuilder();
    for (byte b : digest)
      key.append(String.format(Locale.ROOT, "%02x", b & 255));
    return key.toString();
  }

  static String extension(String mime) throws IOException {
    switch (mime.toLowerCase(Locale.ROOT)) {
      case "text/plain": return "txt";
      case "application/pdf": return "pdf";
      case "application/x-subrip": return "srt";
      case "text/vtt": return "vtt";
      case "image/png": return "png";
      case "image/jpeg": return "jpg";
      case "audio/mpeg": return "mp3";
      case "audio/mp4":
      case "audio/x-m4a": return "m4a";
      case "audio/ogg": return "ogg";
      case "audio/flac": return "flac";
      case "audio/x-wav":
      case "audio/wav": return "wav";
      default: throw new IOException("Unsupported type");
    }
  }

  void stage(InputStream stream, String type) throws Exception {
    stage(stream, type, null);
  }

  void stage(InputStream stream, String type, InboxSource source)
      throws Exception {
    owner.check();
    String suffix = extension(type);
    int limit = type.startsWith("audio/") ? 32 * MIB : 16 * MIB;
    if (list().length >= MAX_ITEMS || directory.getUsableSpace() < limit)
      throw new IOException("Storage full");
    MessageDigest hash = MessageDigest.getInstance("SHA-256");
    File temp = new File(directory, UUID.randomUUID() + ".partial");
    synchronized (writing) {
      writing.add(temp);
    }
    try {
      try (FileOutputStream out = new FileOutputStream(temp)) {
        byte[] buf = new byte[32768];
        int size = 0;
        for (int n; (n = stream.read(buf)) > 0;) {
          owner.check();
          size += n;
          if (size > limit) throw new IOException("File too large");
          hash.update(buf, 0, n);
          out.write(buf, 0, n);
        }
        if (size == 0) throw new IOException("Empty file");
        out.getFD().sync();
      }
      File result = resolve(hex(hash.digest()) + "." + suffix);
      // Revoke and publication are mutually exclusive, including a switch A → B → A.
      synchronized (owner) {
        owner.check();
        synchronized (writing) {
          if (result.exists()) return;
          // The payload's rename is the commit point. Reopening the directory
          // reaps any orphaned metadata if the process dies before this point.
          try {
            if (source != null) source.write(result);
            if (!temp.renameTo(result)) throw new IOException();
          } catch (IOException error) {
            InboxSource.metadata(result).delete();
            throw error;
          }
        }
      }
    } finally {
      synchronized (writing) {
        writing.remove(temp);
        if (temp.exists()) temp.delete();
      }
    }
  }

  void remove(String id) throws IOException {
    File file = resolve(id);
    synchronized (owner) {
      owner.check();
      synchronized (writing) {
        File source = InboxSource.metadata(file);
        if (source.exists() && !source.delete()) throw new IOException();
        if (file.exists() && !file.delete()) throw new IOException();
      }
    }
  }

  File[] list() throws IOException {
    File[] files = directory.listFiles((dir, name) -> valid(name));
    if (files == null) throw new IOException();
    return files;
  }

  private static boolean valid(String name) {
    return name.matches(
        "[a-f0-9]{64}\\.(txt|srt|vtt|pdf|m4a|mp3|wav|ogg|flac|png|jpg)");
  }

  File resolve(String id) throws IOException {
    if (!valid(id)) throw new IOException();
    return new File(directory, id);
  }
}
