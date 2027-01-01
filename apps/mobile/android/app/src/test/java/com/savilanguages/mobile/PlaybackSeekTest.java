package com.savilanguages.mobile;

import static org.junit.Assert.assertEquals;
import androidx.media3.common.C;
import org.junit.Test;

public class PlaybackSeekTest {
  @Test
  public void lockScreenSeeksStayInTheMixEvenAfterResume() {
    for (long duration : new long[] {30_000L, C.TIME_UNSET}) {
      assertEquals(5500L, PlaybackSeek.target(-4000, duration, 5500, 9000));
      assertEquals(5500L, PlaybackSeek.target(1100, duration, 5500, 9000));
      assertEquals(6700L, PlaybackSeek.target(6700, duration, 5500, 9000));
      assertEquals(8999L, PlaybackSeek.target(9000, duration, 5500, 9000));
      assertEquals(8999L, PlaybackSeek.target(16000, duration, 5500, 9000));
      assertEquals(0L, PlaybackSeek.target(9000, duration, 0, 1));
      // Review previews and whole episodes retain their normal seeking.
      assertEquals(16000L, PlaybackSeek.target(16000, duration, -1, 9000));
      assertEquals(16000L, PlaybackSeek.target(16000, duration, -1, -1));
    }
    assertEquals(6500L, PlaybackSeek.target(7400, 6500, 5500, 9000));
  }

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
