package com.savilanguages.mobile;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.*;

/** Private recordings belong to an account and are never uploaded by this store. */
final class CaptureStore {
  static final int MAX_BYTES = 16000 * 2 * 60 * 10;
  final File directory;
  static final class Entry {
    final String id, state, error, sessionId;
    final int partNumber;
    final long createdAt, durationMs;
    Entry(String id, Properties p, String active, File audio) {
      this.id=id; String saved=p.getProperty("state","interrupted");
      state=saved.equals("recording")&&!id.equals(active)?"interrupted":saved;
      error=p.getProperty("error","");
      createdAt=Long.parseLong(p.getProperty("createdAt","0"));
      // An interrupted writer never published the final duration. The review
      // reader validates the PCM header before offering these samples.
      long bytes = state.equals("interrupted") ? audio.length() - 44 : 0;
      durationMs = bytes > 0 && bytes <= MAX_BYTES && bytes % 2 == 0
          ? bytes * 1000L / (CaptureWavWriter.RATE * 2)
          : Long.parseLong(p.getProperty("durationMs","0"));
      sessionId=p.getProperty("sessionId","");
      partNumber=Integer.parseInt(p.getProperty("partNumber","0"));
    }
  }
  CaptureStore(File root,String owner) throws Exception {
    if(owner==null||owner.isBlank()||owner.length()>512)throw new IllegalArgumentException("Sign in to record audio");
    byte[] hash=MessageDigest.getInstance("SHA-256").digest(owner.getBytes(StandardCharsets.UTF_8));
    StringBuilder name=new StringBuilder();for(byte b:hash)name.append(String.format("%02x",b&255));
    directory=new File(new File(root,"captures"),name.toString());
    if(!directory.isDirectory()&&!directory.mkdirs())throw new IOException("Device recording storage is unavailable");
  }
  File audio(String id) {validate(id);return new File(directory,id+".wav");}
  private File metadata(String id){validate(id);return new File(directory,id+".properties");}
  private static void validate(String id){if(id==null||!id.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"))throw new IllegalArgumentException("Invalid recording");}
  synchronized String create() throws IOException {
    String id=UUID.randomUUID().toString();Properties p=new Properties();
    p.setProperty("createdAt",Long.toString(System.currentTimeMillis()));p.setProperty("state","recording");save(id,p);return id;
  }
  synchronized void createPart(String id,String sessionId,int partNumber) throws IOException {
    validate(id);validate(sessionId);
    if(partNumber<1)throw new IllegalArgumentException("Invalid recording part");
    Properties p=new Properties();p.setProperty("createdAt",Long.toString(System.currentTimeMillis()));
    p.setProperty("state","recording");p.setProperty("sessionId",sessionId);
    p.setProperty("partNumber",Integer.toString(partNumber));save(id,p);
  }
  private Properties read(String id) throws IOException {Properties p=new Properties();try(InputStream in=new FileInputStream(metadata(id))){p.load(in);}return p;}
  private void save(String id,Properties p) throws IOException {
    Path target = metadata(id).toPath();
    Path next = Files.createTempFile(directory.toPath(), id, ".partial");
    try {
      try (FileOutputStream out = new FileOutputStream(next.toFile())) {
        p.store(out, null);
        out.getFD().sync();
      }
      Files.move(next, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
    } finally {
      Files.deleteIfExists(next);
    }
  }
  synchronized void finish(String id,long duration,boolean audible,String error) throws IOException {
    Properties p=read(id);p.setProperty("durationMs",Long.toString(duration));
    p.setProperty("state",!error.isEmpty()?"error":audible?"ready":"silent");p.setProperty("error",error);save(id,p);
  }
  synchronized List<Entry> list(String active) throws IOException {
    List<Entry> entries=new ArrayList<>();File[] files=directory.listFiles((d,n)->n.endsWith(".properties"));
    if (files != null) for (File f : files) {
      String id = f.getName().replace(".properties", "");
      try {
        entries.add(new Entry(id, read(id), active, audio(id)));
      } catch (IllegalArgumentException ignored) {}
    }
    entries.sort((a,b)->Long.compare(b.createdAt,a.createdAt));return entries;
  }
  synchronized void remove(String id,String active) throws IOException {
    if(id.equals(active))throw new IllegalStateException("Stop recording before removing it");
    File audio=audio(id);if(audio.exists()&&!audio.delete())throw new IOException("Could not remove recording audio");
    File meta=metadata(id);if(meta.exists()&&!meta.delete())throw new IOException("Could not remove recording details");
  }
}
