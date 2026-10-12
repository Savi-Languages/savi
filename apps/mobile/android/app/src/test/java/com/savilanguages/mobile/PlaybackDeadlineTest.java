package com.savilanguages.mobile;

import static org.junit.Assert.assertEquals;
import org.junit.Test;

public class PlaybackDeadlineTest {
  @Test
  public void preservesEpochMillisecondsBeyondJsonIntegerRange() {
    long deadline = 1_789_364_000_000L;
    assertEquals(deadline, PlaybackDeadline.read(Long.valueOf(deadline)));
    assertEquals(deadline, PlaybackDeadline.read(Double.valueOf(deadline)));
    assertEquals(-1, PlaybackDeadline.read(Integer.valueOf(-1)));
  }

  @Test
  public void missingOrNonfiniteDeadlineDisablesTheTimer() {
    assertEquals(-1, PlaybackDeadline.read(null));
    assertEquals(-1, PlaybackDeadline.read(Double.NaN));
    assertEquals(-1, PlaybackDeadline.read(Double.POSITIVE_INFINITY));
  }
}
