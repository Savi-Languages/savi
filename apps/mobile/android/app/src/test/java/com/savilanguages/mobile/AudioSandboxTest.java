package com.savilanguages.mobile;

import static org.junit.Assert.*;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class AudioSandboxTest {
  @Rule public TemporaryFolder temp = new TemporaryFolder();

  @Test
  public void acceptsTheSameAppThroughItsDirectoryAlias() throws Exception {
    File root = temp.newFolder("app"), audio = new File(root, "clip.wav");
    audio.createNewFile();
    File alias = new File(temp.getRoot(), "alias");
    Files.createSymbolicLink(alias.toPath(), root.toPath());
    assertEquals(audio.getCanonicalFile(), AudioSandbox.resolve(alias.getPath(), audio.getPath()));
  }

  @Test
  public void rejectsSiblingPrefixAndSymlinkEscape() throws Exception {
    File root = temp.newFolder("app"),
        other = temp.newFolder("app-other"),
        audio = new File(other, "clip.wav");
    audio.createNewFile();
    File link = new File(root, "escape");
    Files.createSymbolicLink(link.toPath(), other.toPath());
    for (File candidate : new File[] {audio, new File(link, "clip.wav")}) {
      try {
        AudioSandbox.resolve(root.getPath(), candidate.getPath());
        fail("outside file accepted");
      } catch (IOException expected) {
        assertEquals("Recording is outside this app", expected.getMessage());
      }
    }
  }
}
