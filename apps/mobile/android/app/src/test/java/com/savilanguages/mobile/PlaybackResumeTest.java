package com.savilanguages.mobile;

import static org.junit.Assert.*;
import org.junit.Test;

public class PlaybackResumeTest {
  private PlaybackResume sample() {
    return new PlaybackResume("account-a", "episode-8", "native-id",
        "file:///private/audio.m4a", "第八話", "Show", "https://example.com/art.jpg",
        600_000, 1.25f, new long[] {0, 1000, 4500});
  }

  @Test public void roundTripsColdStartMetadataWithoutCredentialsOrAutoplay() {
    PlaybackResume copy = PlaybackResume.decode(sample().encode(), "account-a");
    assertNotNull(copy);
    assertEquals("episode-8", copy.episodeId);
    assertEquals("第八話", copy.title);
    assertEquals(1.25f, copy.speed, 0);
    assertArrayEquals(new long[] {0, 1000, 4500}, copy.lineStarts);
    assertFalse(sample().encode().contains("playing"));
  }

  @Test public void rejectsAnotherAccountAndSignedOutState() {
    assertNull(PlaybackResume.decode(sample().encode(), "account-b"));
    assertNull(PlaybackResume.decode(sample().encode(), ""));
  }

  @Test public void rejectsCorruptionAndUnsupportedSchema() {
    assertNull(PlaybackResume.decode("garbage", "account-a"));
    assertNull(PlaybackResume.decode(sample().encode().replace("version=1", "version=2"), "account-a"));
    assertNull(PlaybackResume.decode(sample().encode().replace("speed=1.25", "speed=NaN"), "account-a"));
  }

  @Test public void doesNotSaveTransientClipsOrRemoteCredentialBearingSources() {
    assertFalse(new PlaybackResume("", "episode", "id", "file:///audio", "Title", "", "", 100, 1, new long[0]).valid());
    assertFalse(new PlaybackResume("a", "e", "id", "https://host/audio?token=secret", "Title", "", "", 100, 1, new long[0]).valid());
  }
}
