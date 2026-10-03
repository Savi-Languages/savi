package com.savilanguages.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;

import org.junit.Test;

public class PlaybackCheckpointTest {
  @Test
  public void scopesKeysByOwnerAndEpisodeWithoutAmbiguousConcatenation() {
    assertNotEquals(
        PlaybackCheckpoint.key("account-a", "show/episode"),
        PlaybackCheckpoint.key("account-b", "show/episode"));
    assertNotEquals(
        PlaybackCheckpoint.key("ab", "c"),
        PlaybackCheckpoint.key("a", "bc"));
  }

  @Test
  public void authorizesCheckpointReadsOnlyForTheSelectedSignedInOwner() {
    assertEquals(true, PlaybackCheckpoint.canRead("account-a", "account-a"));
    assertEquals(false, PlaybackCheckpoint.canRead("account-a", "account-b"));
    assertEquals(false, PlaybackCheckpoint.canRead("", "account-a"));
    assertEquals(false, PlaybackCheckpoint.canRead(null, "account-a"));
    assertEquals(false, PlaybackCheckpoint.canRead("account-a", null));
  }

  @Test
  public void preservesAResumableSleepTimerPosition() {
    assertEquals(300_359, PlaybackCheckpoint.position(300_359, 600_000, false));
  }

  @Test
  public void storesRestartTombstonesForTheBeginningAndCompletedEpisodes() {
    assertEquals(0, PlaybackCheckpoint.position(2_999, 600_000, false));
    assertEquals(0, PlaybackCheckpoint.position(598_000, 600_000, false));
    assertEquals(0, PlaybackCheckpoint.position(300_000, 600_000, true));
  }
}
