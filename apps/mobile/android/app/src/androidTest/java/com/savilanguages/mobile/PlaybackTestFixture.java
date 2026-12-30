package com.savilanguages.mobile;

import static org.junit.Assert.*;
import android.content.*;
import android.media.browse.MediaBrowser;
import android.media.session.*;
import android.os.*;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BooleanSupplier;
import org.junit.*;
import org.junit.runner.RunWith;

public abstract class PlaybackTestFixture {
  Context context;
  MediaBrowser browser;
  MediaController controller;
  List<MediaBrowser.MediaItem> children;

  @Before public void setup() {
    context=InstrumentationRegistry.getInstrumentation().getTargetContext();
    assertTrue("Never seed a personal app", context.getPackageName().endsWith(".qa"));
  }
  void main(Runnable action) { InstrumentationRegistry.getInstrumentation().runOnMainSync(action); }
  void waitFor(String message, BooleanSupplier condition) throws Exception {
    long end=SystemClock.elapsedRealtime()+10_000;
    while (SystemClock.elapsedRealtime()<end) { if (condition.getAsBoolean()) return; Thread.sleep(50); }
    fail(message);
  }
  void seed() {
    main(() -> PlaybackService.selectOwner(context, "qa-resume-owner"));
    PlaybackResume saved=new PlaybackResume("qa-resume-owner", "qa-episode-8", "qa-native",
        "asset:///public/qa-audio.m4a", "Resumption test episode", "Savi QA", "", 11_000, 1.25f,
        new long[] {0, 3000, 7000});
    context.getSharedPreferences(PlaybackResume.PREFERENCES, 0).edit()
        .remove(PlaybackResume.NEXT)
        .putString(PlaybackResume.TRACK, saved.encode()).commit();
    context.getSharedPreferences(PlaybackCheckpoint.PREFERENCES, 0).edit()
        .remove(PlaybackResume.SESSION)
        .putLong(PlaybackCheckpoint.key(saved.owner, saved.episodeId), 4000).commit();
  }
  void connect() throws Exception {
    CountDownLatch connected=new CountDownLatch(1), loaded=new CountDownLatch(1);
    main(() -> {
      browser=new MediaBrowser(context, new ComponentName(context, PlaybackService.class),
          new MediaBrowser.ConnectionCallback() {
            @Override public void onConnected() { connected.countDown(); }
          }, null);
      browser.connect();
    });
    assertTrue("Browser must connect", connected.await(10, TimeUnit.SECONDS));
    main(() -> {
      controller=new MediaController(context, browser.getSessionToken());
      browser.subscribe(browser.getRoot(), new MediaBrowser.SubscriptionCallback() {
        @Override public void onChildrenLoaded(String root, List<MediaBrowser.MediaItem> items) {
          children=items; loaded.countDown();
        }
      });
    });
    assertTrue("Recent item must load", loaded.await(10, TimeUnit.SECONDS));
  }
  void foregroundApp() throws Exception {
    context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    Thread.sleep(1000);
  }
  void playAndPause() throws Exception {
    controller.getTransportControls().play();
    waitFor("Native engine must play", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    assertTrue(controller.getPlaybackState().getPosition()>=3900);
    controller.getTransportControls().pause();
    waitFor("Pause must settle", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
    Thread.sleep(300); // Native playback-thread acknowledgement and durable checkpoint.
  }
  PluginCall call(String method, JSObject data) {
    return new PluginCall(null, "SaviPlayback", "test", method, data) {
      @Override public void resolve() {}
      @Override public void resolve(JSObject value) {}
      @Override public void reject(String message) { throw new AssertionError(message); }
      @Override public void reject(String message, String code) { throw new AssertionError(code + ": " + message); }
    };
  }

  void queueSuccessor() {
    main(() -> PlaybackService.instance.action("queue", call("queue", new JSObject()
        .put("url", "asset:///public/qa-audio.m4a").put("title", "Next episode")
        .put("episodeId", "qa-next").put("durationMs", 30260))));
  }

  org.json.JSONArray heardCues() {
    org.json.JSONArray cues=new org.json.JSONArray();
    for(int i=0;i<3;i++)cues.put(new JSObject().put("index",i).put("startMs",i*2000)
        .put("endMs",(i+1)*2000).put("text","gato "+i));
    return cues;
  }
  @After public void cleanup() throws Exception {
    releaseService();
    // A detached card can outlive the service and affect the next test.
    if (context.getPackageName().endsWith(".qa")) {
      main(() -> PlaybackService.selectOwner(context, ""));
      context.getSystemService(android.app.NotificationManager.class)
          .cancel(4031);
    }
  }

  void releaseService() throws Exception {
    if (controller != null) controller.getTransportControls().pause();
    main(() -> { if (browser != null) browser.disconnect(); });
    context.stopService(new Intent(context, PlaybackService.class));
    waitFor("Service released", () -> PlaybackService.instance==null);
    browser=null;
    controller=null;
  }
}
