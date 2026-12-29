package com.savilanguages.mobile;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.UUID;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import static org.junit.Assert.*;

public class InboxStageTest {
  @Rule public TemporaryFolder folder = new TemporaryFolder();

  @Test public void isolatesAndDeduplicatesAcrossRestarts() throws Exception {
    InboxStage a = new InboxStage(folder.getRoot(), "a");
    byte[] content = "An example".getBytes("UTF-8");
    a.stage(new ByteArrayInputStream(content), "text/plain");
    InboxStage reopened = new InboxStage(folder.getRoot(), "a");
    reopened.stage(new ByteArrayInputStream(content), "text/plain");
    assertEquals(1, reopened.list().length);
    assertEquals(0, new InboxStage(folder.getRoot(), "b").list().length);
    assertThrows(IOException.class, () -> a.resolve("../private.txt"));
    assertThrows(IOException.class, () -> InboxStage.extension("video/mp4"));
    assertThrows(IOException.class, () -> new InboxStage(folder.getRoot(), ""));
  }

  @Test public void rejectsEmptyAndInterruptedCopies() throws Exception {
    InboxStage a = new InboxStage(folder.getRoot(), "a");
    assertThrows(IOException.class, () ->
        a.stage(new ByteArrayInputStream(new byte[0]), "audio/mpeg"));
    InputStream interrupted = new InputStream() {
      int count = 0;
      public int read() throws IOException {
        if (count++ < 8192) return 1;
        throw new IOException("interrupted");
      }
    };
    assertThrows(IOException.class, () -> a.stage(interrupted, "audio/ogg"));
    assertEquals(0, a.list().length);
  }

  @Test public void rejectsOversizedAndCanRetry() throws Exception {
    InboxStage a = new InboxStage(folder.getRoot(), "a");
    byte[] huge = new byte[16 * InboxStage.MIB + 1];
    assertThrows(IOException.class, () ->
        a.stage(new ByteArrayInputStream(huge), "image/jpeg"));
    assertEquals(0, a.list().length);
    a.stage(new ByteArrayInputStream(new byte[256]), "image/jpeg");
    assertEquals(1, a.list().length);
  }

  @Test public void reopensWithoutAbandonedCopiesOrDisturbingLiveWrites()
      throws Exception {
    File root = folder.getRoot();
    InboxStage store = new InboxStage(root, "a");
    store.stage(new ByteArrayInputStream(new byte[] {1}), "text/plain");
    File saved = store.list()[0];
    File partial = new File(saved.getParentFile(), UUID.randomUUID() + ".partial");
    Files.write(partial.toPath(), new byte[] {2});
    new InboxStage(root, "b");
    assertTrue(partial.exists());
    new InboxStage(root, "a");
    assertFalse("Dead process left private bytes behind", partial.exists());
    assertTrue(saved.isFile());

    InputStream reading = new ByteArrayInputStream(new byte[] {3}) {
      @Override public int read(byte[] bytes) throws IOException {
        try {
          new InboxStage(root, "a").list();
        } catch (Exception e) {
          throw new IOException(e);
        }
        return super.read(bytes);
      }
    };
    store.stage(reading, "text/plain");
    assertEquals(2, store.list().length);
  }

  @Test public void switchAtEndOfCopyNeverPublishesOrLeavesPartialBytes()
      throws Exception {
    File root = folder.getRoot();
    InboxSession session = new InboxSession();
    session.select("a");
    InboxSession.Owner original = session.checked("a");
    InboxStage store = new InboxStage(root, original);
    store.stage(new ByteArrayInputStream(new byte[] {1}), "text/plain");
    File saved = store.list()[0];
    InputStream changing = new ByteArrayInputStream(new byte[] {2}) {
      @Override public int read(byte[] bytes) throws IOException {
        int n = super.read(bytes);
        if (n < 0) {
          session.select("b");
          session.select("a");
        }
        return n;
      }
    };
    assertThrows(IOException.class, () -> store.stage(changing, "text/plain"));
    assertArrayEquals(new File[] {saved}, saved.getParentFile().listFiles());
    assertThrows(IOException.class, () -> new InboxStage(root, original));
    assertEquals(0, new InboxStage(root, "b").list().length);
    InboxStage current = new InboxStage(root, session.checked("a"));
    current.stage(new ByteArrayInputStream(new byte[] {2}), "text/plain");
    assertEquals(2, current.list().length);
  }
}
