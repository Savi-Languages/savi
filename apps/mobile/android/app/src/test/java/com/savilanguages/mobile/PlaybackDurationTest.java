package com.savilanguages.mobile;
import static org.junit.Assert.assertEquals;
import androidx.media3.common.C;
import org.junit.Test;
public class PlaybackDurationTest {
  @Test public void fragmentedCaptureUsesKnownDuration() {
    assertEquals(180_000L, PlaybackDuration.milliseconds(C.TIME_UNSET, 180_000L));
    assertEquals(180_000L, PlaybackDuration.milliseconds(0, 180_000L));
  }
  @Test public void engineDurationWinsWhenAvailable() {
    assertEquals(175_432L, PlaybackDuration.milliseconds(175_432L, 180_000L));
  }
  @Test public void missingDurationsRemainZero() {
    assertEquals(0, PlaybackDuration.milliseconds(C.TIME_UNSET, -1));
  }
}
