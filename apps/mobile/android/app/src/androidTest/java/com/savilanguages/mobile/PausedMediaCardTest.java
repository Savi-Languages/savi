package com.savilanguages.mobile;

import static org.junit.Assert.*;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.service.notification.StatusBarNotification;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Observe the original SystemUI token without rebinding the browser. */
@RunWith(AndroidJUnit4.class)
public class PausedMediaCardTest extends PlaybackTestFixture {
  private final CountDownLatch destroyed = new CountDownLatch(1);

  private Notification card() {
    NotificationManager manager =
        context.getSystemService(NotificationManager.class);
    for (StatusBarNotification item : manager.getActiveNotifications()) {
      if (item.getId() == 4031) return item.getNotification();
    }
    return null;
  }

  private long retirePausedTask() throws Exception {
    return retirePausedTask(false);
  }

  private long retirePausedTask(boolean unknownDuration) throws Exception {
    foregroundApp();
    seed();
    connect();
    playAndPause();
    assertNotNull(card());
    MediaSession.Token token =
        card().extras.getParcelable(Notification.EXTRA_MEDIA_SESSION);
    assertNotNull(token);
    controller = new MediaController(context, token);
    long position = controller.getPlaybackState().getPosition();
    main(() -> {
      controller.registerCallback(new MediaController.Callback() {
        @Override public void onSessionDestroyed() {
          destroyed.countDown();
        }
      });
      if (unknownDuration) {
        PlaybackService.instance.catalogDurationMs = 0;
        PlaybackService.instance.saveResume();
      }
      browser.disconnect();
      browser = null;
      // Exercise real paused teardown without assuming ten minutes of uptime.
      PlaybackService.instance.onTaskRemoved(
          new Intent(context, MainActivity.class));
    });
    waitFor("Paused service must stop", () -> PlaybackService.instance == null);
    return position;
  }

  @Test public void retiredCardShowsPositionBeforeOnePlay() throws Exception {
    long paused = retirePausedTask();
    assertNotNull(card());
    assertFalse("The detached player lost its clock",
        destroyed.await(400, TimeUnit.MILLISECONDS));
    assertEquals(controller.getSessionToken(),
        card().extras.getParcelable(Notification.EXTRA_MEDIA_SESSION));
    PlaybackState state = controller.getPlaybackState();
    assertEquals(PlaybackState.STATE_PAUSED, state.getState());
    assertEquals(paused, state.getPosition());
    assertEquals(0f, state.getPlaybackSpeed(), 0f);
    assertTrue(controller.getMetadata().getLong(
        MediaMetadata.METADATA_KEY_DURATION) > paused);
    assertNull(PlaybackService.instance);
    controller.getTransportControls().play();
    assertResumesOnce(paused);
  }

  private void assertResumesOnce(long paused) throws Exception {
    waitFor("One Play must resume on the original card",
        () -> controller.getPlaybackState().getState()
            == PlaybackState.STATE_PLAYING);
    long resumed = controller.getPlaybackState().getPosition();
    assertTrue(resumed >= paused - 100 && resumed < paused + 1500);
    waitFor("Clock must advance",
        () -> controller.getPlaybackState().getPosition() > resumed + 300);
  }

  @Test public void playButtonStartsForegroundPlayback() throws Exception {
    long paused = retirePausedTask();
    PendingIntent play = card().actions[0].actionIntent;
    if (android.os.Build.VERSION.SDK_INT >= 31) {
      assertTrue("Play must request foreground delivery",
          play.isForegroundService());
    }
    play.send();
    assertResumesOnce(paused);
  }

  @Test public void passiveBrowseKeepsDecodedDuration() throws Exception {
    long paused = retirePausedTask(true);
    MediaController original = controller;
    String key = MediaMetadata.METADATA_KEY_DURATION;
    long duration = original.getMetadata().getLong(key);
    assertTrue(duration > paused);
    connect();
    assertEquals(original.getSessionToken(), controller.getSessionToken());
    assertEquals(duration, controller.getMetadata().getLong(key));
    assertEquals(paused, controller.getPlaybackState().getPosition());
    assertEquals(PlaybackState.STATE_PAUSED,
        controller.getPlaybackState().getState());
  }

  @Test public void discardingCardReleasesSession() throws Exception {
    retirePausedTask();
    card().deleteIntent.send();
    assertTrue(destroyed.await(2, TimeUnit.SECONDS));
    assertNull(PlaybackService.instance);
  }

  @Test public void changingAccountRemovesTheIdleCard() throws Exception {
    retirePausedTask();
    PendingIntent stalePlay = card().actions[0].actionIntent;
    main(() -> PlaybackService.selectOwner(context, ""));
    waitFor("Clear the previous user's notification", () -> card() == null);
    assertTrue(destroyed.await(2, TimeUnit.SECONDS));
    controller.getTransportControls().play();
    stalePlay.send();
    Thread.sleep(600);
    waitFor("Signed-out Play must stop",
        () -> PlaybackService.instance == null);
    assertNull(card());
  }
}
