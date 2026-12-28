package com.savilanguages.mobile;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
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
}
