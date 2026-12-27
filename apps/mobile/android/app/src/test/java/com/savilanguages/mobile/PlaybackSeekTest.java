package com.savilanguages.mobile;

import static org.junit.Assert.assertEquals;
import androidx.media3.common.C;
import org.junit.Test;

public class PlaybackSeekTest {
  @Test
  public void unknownDurationStillSeeksWhereTheUserAsked() {
    // The regression: a 22:30 capture whose duration never resolves. Clamping
    // against the TIME_UNSET sentinel sent every drag back to the start.
    assertEquals(675_000L, PlaybackSeek.target(675_000L, C.TIME_UNSET));
    assertEquals(1_349_000L, PlaybackSeek.target(1_349_000L, C.TIME_UNSET));
    assertEquals(0L, PlaybackSeek.target(0L, C.TIME_UNSET));
  }

  @Test
  public void aDurationTheEngineKnowsStillBoundsTheTarget() {
    assertEquals(1_000L, PlaybackSeek.target(1_000L, 26_061L));
    assertEquals(26_061L, PlaybackSeek.target(999_999L, 26_061L));
  }

  @Test
  public void negativeOrZeroDurationsNeverPinTheTargetToZero() {
    assertEquals(5_000L, PlaybackSeek.target(5_000L, 0L));
    assertEquals(5_000L, PlaybackSeek.target(5_000L, -1L));
    assertEquals(0L, PlaybackSeek.target(-5_000L, 26_061L));
  }
}
