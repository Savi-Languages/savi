package com.savilanguages.mobile;

import static org.junit.Assert.*;
import android.app.NotificationManager;
import android.content.*;
import android.media.browse.MediaBrowser;
import android.media.session.*;
import android.os.*;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.*;
import java.util.concurrent.*;
import org.junit.*;
import org.junit.runner.RunWith;

/** Runs only in the separate synthetic QA app. No personal account data. */
@RunWith(AndroidJUnit4.class)
public class PlaybackResumptionTest extends PlaybackTestFixture {

  @Test public void subtitleBoundaryIsAPauseAndResumesWithoutRewinding() throws Exception {
    foregroundApp(); seed(); connect(); playAndPause();
    long before=controller.getPlaybackState().getPosition();
    main(() -> PlaybackService.instance.action("boundary", call("boundary",
        new JSObject().put("endMs", (double)(before+700)))));
    controller.getTransportControls().play();
    waitFor("Subtitle must start", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    waitFor("Subtitle must pause", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
    assertFalse("A subtitle pause must not advertise whole-episode completion", nativeState().optBoolean("ended"));
    long stopped=controller.getPlaybackState().getPosition();
    main(() -> PlaybackService.instance.action("boundary", call("boundary", new JSObject().put("endMs", -1))));
    controller.getTransportControls().play();
    waitFor("Explicit Play must resume", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    assertTrue("Resume must not rewind", controller.getPlaybackState().getPosition()>=stopped-100);
  }
  private String savedEpisode() {
    PlaybackResume saved=PlaybackResume.decode(context.getSharedPreferences(PlaybackResume.PREFERENCES, 0)
        .getString(PlaybackResume.TRACK, ""), "qa-resume-owner");
    return saved==null?"":saved.episodeId;
  }
  private JSObject nativeState() {
    java.util.concurrent.atomic.AtomicReference<JSObject> state=new java.util.concurrent.atomic.AtomicReference<>();
    main(() -> PlaybackService.instance.status(new PluginCall(null,"SaviPlayback","test","status",new JSObject()) {
      @Override public void resolve(JSObject value) { state.set(value); }
    }));
    return state.get();
  }

  @Test public void lateQueueContinuesAnEpisodeThatAlreadyEnded() throws Exception {
    seed(); connect(); foregroundApp();
    controller.getTransportControls().play();
    waitFor("Playing", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    controller.getTransportControls().seekTo(29900);
    waitFor("Completed", () -> nativeState().optBoolean("ended"));
    queueSuccessor();
    waitFor("Late successor must play", () -> savedEpisode().equals("qa-next")
        && controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
  }

  @Test public void sleepDeadlineSurvivesAutomaticEpisodeTransition() throws Exception {
    seed(); connect(); foregroundApp();
    controller.getTransportControls().play();
    waitFor("Playing", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    queueSuccessor();
    main(() -> PlaybackService.instance.action("sleep", call("sleep", new JSObject().put("deadline", System.currentTimeMillis()+2500))));
    controller.getTransportControls().seekTo(29900);
    InstrumentationRegistry.getInstrumentation().getUiAutomation().performGlobalAction(2);
    waitFor("Successor starts", () -> savedEpisode().equals("qa-next")
        && controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    waitFor("Original sleep deadline stops successor", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
    Thread.sleep(500);
    assertEquals(PlaybackState.STATE_PAUSED, controller.getPlaybackState().getState());
    assertTrue(controller.getPlaybackState().getPosition()<3500);
  }

  private void pauseAtEndThenQueue() throws Exception {
    seed(); connect(); foregroundApp();
    controller.getTransportControls().play();
    waitFor("Playing", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    controller.getTransportControls().seekTo(29900);
    waitFor("Completed", () -> nativeState().optBoolean("ended"));
    controller.getTransportControls().pause();
    Thread.sleep(200);
    queueSuccessor();
    Thread.sleep(700);
  }

  @Test public void lateQueueDoesNotOverrideExplicitPause() throws Exception {
    pauseAtEndThenQueue();
    assertEquals("qa-episode-8", savedEpisode());
    assertFalse(nativeState().optBoolean("playing"));
  }

  @Test public void playAfterPausedCompletionStartsTheLateSuccessor() throws Exception {
    pauseAtEndThenQueue();
    controller.getTransportControls().play();
    waitFor("Play should start B instead of rewinding A", () -> savedEpisode().equals("qa-next")
        && nativeState().optBoolean("playing"));
  }

  @Test public void playWhileNextFileIsDownloadingKeepsTheHandoff() throws Exception {
    seed(); connect(); foregroundApp();
    controller.getTransportControls().play();
    waitFor("Playing", () -> nativeState().optBoolean("playing"));
    main(() -> PlaybackService.instance.action("info", call("info", new JSObject()
        .put("episodeId", "qa-episode-8").put("hasSuccessor", true))));
    controller.getTransportControls().seekTo(29900);
    waitFor("Completed", () -> nativeState().optBoolean("ended"));
    main(() -> PlaybackService.instance.action("play", call("play", new JSObject())));
    Thread.sleep(3000);
    assertTrue("Still at the end of A", nativeState().optBoolean("ended"));
    queueSuccessor();
    waitFor("Play still moves to B", () -> savedEpisode().equals("qa-next")
        && nativeState().optBoolean("playing"));
  }

  @Test public void remotePlayCanReplayAStandaloneEpisode() throws Exception {
    seed(); connect(); foregroundApp();
    controller.getTransportControls().play();
    waitFor("Playing", () -> nativeState().optBoolean("playing"));
    controller.getTransportControls().seekTo(29900);
    waitFor("Completed", () -> nativeState().optBoolean("ended"));
    controller.getTransportControls().play();
    waitFor("Standalone replay", () -> nativeState().optBoolean("playing")
        && controller.getPlaybackState().getPosition() < 5000);
  }

  @Test public void coldPlayAfterCompletionStartsTheLateSuccessor() throws Exception {
    pauseAtEndThenQueue();
    releaseService();
    connect();
    assertEquals(PlaybackState.STATE_PAUSED, controller.getPlaybackState().getState());
    controller.getTransportControls().play();
    waitFor("Cold Play should start B", () -> savedEpisode().equals("qa-next")
        && nativeState().optBoolean("playing"));
  }

  @Test public void coldPlayDoesNotRestoreWithdrawnSuccessor() throws Exception {
    seed(); connect(); foregroundApp(); playAndPause();
    queueSuccessor();
    main(() -> PlaybackService.instance.action("queue", call("queue", new JSObject()
        .put("url", "").put("episodeId", "qa-next"))));
    releaseService();
    connect();
    controller.getTransportControls().play();
    waitFor("Resumed A", () -> nativeState().optBoolean("playing"));
    controller.getTransportControls().seekTo(29900);
    waitFor("No successor after withdrawal", () -> nativeState().optBoolean("ended"));
    assertEquals("qa-episode-8", savedEpisode());
  }

  private SaviPlayback playbackPlugin() {
    android.app.Activity activity = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
        .getInstance().getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED)
        .iterator().next();
    return (SaviPlayback) ((MainActivity) activity).getBridge()
        .getPlugin("SaviPlayback").getInstance();
  }

  @Test public void inAppPlayAfterRetirementUsesTheStagedEpisode() throws Exception {
    pauseAtEndThenQueue();
    releaseService();
    main(() -> playbackPlugin().play(call("play", new JSObject().put("id", "qa-native"))));
    waitFor("Bridge Play should start B", () -> savedEpisode().equals("qa-next")
        && nativeState().optBoolean("playing"));
  }

  @Test public void retiredPausedEndIsNotAnAutoplaySignal() throws Exception {
    pauseAtEndThenQueue();
    releaseService();
    java.util.concurrent.atomic.AtomicReference<JSObject> result=new java.util.concurrent.atomic.AtomicReference<>();
    main(() -> playbackPlugin().status(new PluginCall(null, "SaviPlayback", "test", "status",
        new JSObject().put("id", "qa-native")) {
      @Override public void resolve(JSObject value) { result.set(value); }
    }));
    assertFalse("A pause must outlive the service", result.get().optBoolean("ended"));
    assertTrue("Keep the actual endpoint", result.get().optDouble("position") >= 29.9);
  }

  private void resumeDuringDownload() throws Exception {
    seed(); connect(); foregroundApp();
    controller.getTransportControls().play();
    waitFor("Playing", () -> nativeState().optBoolean("playing"));
    main(() -> PlaybackService.instance.action("info", call("info", new JSObject()
        .put("episodeId", "qa-episode-8").put("hasSuccessor", true))));
    controller.getTransportControls().seekTo(29900);
    waitFor("Completed", () -> nativeState().optBoolean("ended"));
    releaseService();
    connect();
    controller.getTransportControls().play();
    Thread.sleep(1500);
    assertFalse("Do not restart A", nativeState().optBoolean("playing"));
    assertTrue("Show the endpoint", nativeState().optDouble("position") >= 29.9);
  }

  @Test public void pendingDownloadSurvivesRetirement() throws Exception {
    resumeDuringDownload();
    queueSuccessor();
    waitFor("Cold Play continues to B", () -> savedEpisode().equals("qa-next")
        && nativeState().optBoolean("playing"));
  }

  @Test public void seekWhileWaitingAfterRetirementReturnsToA() throws Exception {
    resumeDuringDownload();
    main(() -> PlaybackService.instance.action("seek", call("seek", new JSObject().put("position", 8))));
    queueSuccessor();
    waitFor("Seek resumes A", () -> nativeState().optBoolean("playing"));
    assertEquals("qa-episode-8", savedEpisode());
    assertTrue("Seek kept its target", nativeState().optDouble("position") >= 7.9);
  }

  @Test public void retiredStatusAndLateClearReturnTheAdoptedTrack() throws Exception {
    pauseAtEndThenQueue();
    controller.getTransportControls().play();
    waitFor("Next episode playing", () -> savedEpisode().equals("qa-next")
        && nativeState().optBoolean("playing"));
    controller.getTransportControls().seekTo(8000);
    waitFor("Moved", () -> controller.getPlaybackState().getPosition() >= 7900);
    releaseService();
    for (String method : new String[]{"status", "queue"}) {
      java.util.concurrent.atomic.AtomicReference<JSObject> result=new java.util.concurrent.atomic.AtomicReference<>();
      main(() -> {
        PluginCall request=new PluginCall(null, "SaviPlayback", "test", method, new JSObject()
            .put("id", "qa-native").put("url", "").put("episodeId", "qa-next")) {
          @Override public void resolve(JSObject state) { result.set(state); }
        };
        if (method.equals("status")) playbackPlugin().status(request);
        else playbackPlugin().queue(request);
      });
      assertNotNull(method, result.get());
      assertEquals("qa-next", result.get().getString("episodeId"));
      assertTrue(result.get().optDouble("position") >= 7.9);
      assertFalse(result.get().optBoolean("playing"));
    }
  }

  @Test public void withdrawalWhileServiceIsGoneClearsTheRecentQueue() throws Exception {
    seed(); connect(); foregroundApp(); playAndPause();
    queueSuccessor();
    releaseService();
    main(() -> {
      playbackPlugin().queue(call("queue", new JSObject().put("id", "qa-native")
          .put("url", "").put("episodeId", "qa-next")));
    });
    assertFalse(context.getSharedPreferences(PlaybackResume.PREFERENCES, 0)
        .contains(PlaybackResume.NEXT));
    assertEquals("qa-episode-8", savedEpisode());
  }

  @Test public void coldPlayPreservesPausedTailAndSuccessor() throws Exception {
    seed(); connect(); foregroundApp(); playAndPause();
    queueSuccessor();
    controller.getTransportControls().seekTo(28000);
    waitFor("Paused in the last three seconds", () -> controller.getPlaybackState().getPosition() >= 27900);
    // Release the service just as Android can after its ten-minute idle timeout.
    releaseService();
    connect();
    assertEquals(PlaybackState.STATE_PAUSED, controller.getPlaybackState().getState());
    assertTrue("SystemUI must show the paused position", controller.getPlaybackState().getPosition() >= 27900);
    controller.getTransportControls().play();
    waitFor("Resumed the paused tail", () -> controller.getPlaybackState().getPosition() >= 27900
        && nativeState().optBoolean("playing"));
    waitFor("Next episode survived service retirement", () -> savedEpisode().equals("qa-next")
        && nativeState().optBoolean("playing"));
  }

  @Test public void sentencePreviewAtFileEndDoesNotAdvance() throws Exception {
    seed(); connect(); foregroundApp();
    controller.getTransportControls().play();
    waitFor("Playing", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    queueSuccessor();
    main(() -> PlaybackService.instance.action("boundary", call("boundary", new JSObject().put("endMs", 31000))));
    controller.getTransportControls().seekTo(29900);
    waitFor("Preview completed", () -> nativeState().optBoolean("ended"));
    Thread.sleep(500);
    assertEquals("qa-episode-8", savedEpisode());
    assertFalse(nativeState().optBoolean("playing"));
  }

  @Test public void browseIsSilentAndPlayRestoresCheckpoint() throws Exception {
    seed(); connect();
    assertEquals(1, children.size());
    assertEquals("qa-episode-8", children.get(0).getMediaId());
    assertEquals(PlaybackState.STATE_PAUSED, controller.getPlaybackState().getState());
    assertEquals(4000, controller.getPlaybackState().getPosition());
    assertEquals(0, context.getSystemService(NotificationManager.class).getActiveNotifications().length);
    foregroundApp(); playAndPause();
    long position=controller.getPlaybackState().getPosition();
    assertEquals(position, context.getSharedPreferences(PlaybackCheckpoint.PREFERENCES, 0)
        .getLong(PlaybackCheckpoint.key("qa-resume-owner", "qa-episode-8"), -1));
    assertEquals(0, controller.getPlaybackState().getPlaybackSpeed(), 0);
  }

  @Test public void explicitDismissAndAccountChangeRemoveRecent() throws Exception {
    seed(); connect(); foregroundApp(); playAndPause();
    controller.getTransportControls().stop();
    waitFor("Dismiss clears descriptor", () -> !context.getSharedPreferences(PlaybackResume.PREFERENCES, 0).contains(PlaybackResume.TRACK));
    seed();
    main(() -> PlaybackService.selectOwner(context, "different-account"));
    assertFalse(context.getSharedPreferences(PlaybackResume.PREFERENCES, 0).contains(PlaybackResume.TRACK));
    assertNull(PlaybackResume.decode(new PlaybackResume("old", "e", "i", "file:///a", "t", "", "", 10, 1, new long[0]).encode(), "different-account"));
  }

  @Test public void checkpointLookupCannotReadAnotherAccountsPosition() throws Exception {
    seed(); connect();
    context.getSharedPreferences(PlaybackCheckpoint.PREFERENCES, 0).edit()
        .putLong(PlaybackCheckpoint.key("different-account", "qa-episode-8"), 7777).commit();
    JSObject own=PlaybackService.instance.checkpoint("qa-resume-owner", "qa-episode-8");
    assertTrue(own.getBool("found"));
    assertEquals(4000L, own.getLong("positionMs"));

    JSObject other=PlaybackService.instance.checkpoint("different-account", "qa-episode-8");
    assertFalse(other.getBool("found"));
    assertEquals(0L, other.getLong("positionMs"));
  }

  @Test public void rejectedSuccessorLeavesTheCurrentEpisodePlayable() throws Exception {
    seed(); connect(); foregroundApp(); playAndPause();
    long before=controller.getPlaybackState().getPosition();
    java.util.concurrent.atomic.AtomicReference<String> rejection=
        new java.util.concurrent.atomic.AtomicReference<>();
    main(() -> PlaybackService.instance.action("queue", new PluginCall(
        null, "SaviPlayback", "test", "queue", new JSObject()
            .put("url", "https://invalid.example/audio.m4a")
            .put("title", "Unavailable successor")
            .put("episodeId", "missing-next")) {
      @Override public void resolve() { rejection.set("unexpected resolve"); }
      @Override public void reject(String message) { rejection.set(message); }
    }));
    assertEquals("Playback action failed", rejection.get());
    assertEquals("qa-episode-8", savedEpisode());

    controller.getTransportControls().play();
    waitFor("Current episode must remain playable", () ->
        controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    assertTrue(controller.getPlaybackState().getPosition()>=before-100);
  }

  @Test public void missingFileIsNotOffered() throws Exception {
    seed();
    PlaybackResume missing=new PlaybackResume("qa-resume-owner", "missing", "id",
        new java.io.File(context.getFilesDir(), "does-not-exist.m4a").toURI().toString(), "Missing", "", "", 10, 1, new long[0]);
    context.getSharedPreferences(PlaybackResume.PREFERENCES, 0).edit().putString(PlaybackResume.TRACK, missing.encode()).commit();
    connect(); assertTrue(children.isEmpty());
  }

  @Test public void sleepPauseKeepsRecentAndCanResume() throws Exception {
    seed(); connect(); foregroundApp();
    controller.getTransportControls().play();
    waitFor("Playing", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    waitFor("Audio clock must advance", () -> controller.getPlaybackState().getPosition()>4000);
    long startPosition=controller.getPlaybackState().getPosition();
    long deadline=System.currentTimeMillis()+1000;
    main(() -> PlaybackService.instance.action("sleep", call("sleep", new JSObject().put("deadline", deadline))));
    // Actual elapsed deadline while the activity is backgrounded, not a fake clock.
    InstrumentationRegistry.getInstrumentation().getUiAutomation().performGlobalAction(2);
    waitFor("Sleep deadline must pause", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
    Thread.sleep(300);
    assertTrue(context.getSharedPreferences(PlaybackResume.PREFERENCES, 0).contains(PlaybackResume.TRACK));
    long position=controller.getPlaybackState().getPosition();
    assertTrue("Sleep must not expire early", System.currentTimeMillis()>=deadline);
    assertTrue("Sleep position "+position+" from "+startPosition,
        position>=startPosition && position<startPosition+3000);
    Thread.sleep(500);
    assertEquals(position, controller.getPlaybackState().getPosition());
    foregroundApp();
    controller.getTransportControls().play();
    waitFor("Explicit resume after sleep", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    Thread.sleep(300);
    assertEquals(PlaybackState.STATE_PLAYING, controller.getPlaybackState().getState());
  }

  @Test public void webviewAdoptsResumedEngineWithoutRewind() throws Exception {
    seed(); connect(); foregroundApp(); playAndPause();
    java.util.concurrent.atomic.AtomicReference<JSObject> live=new java.util.concurrent.atomic.AtomicReference<>();
    main(() -> PlaybackService.instance.status(new PluginCall(null, "SaviPlayback", "test", "status", new JSObject()) {
      @Override public void resolve(JSObject value) { live.set(value); }
    }));
    long before=Math.round(live.get().getDouble("position")*1000);
    main(() -> PlaybackService.instance.load(call("load", new JSObject()
        .put("url", "https://localhost/qa-audio.m4a").put("id", "new-webview-id")
        .put("owner", "qa-resume-owner").put("episodeId", "qa-episode-8").put("startMs", 0))));
    long adopted=controller.getPlaybackState().getPosition();
    // Compare the live engine clock, not a stale MediaSession tick published
    // before ExoPlayer acknowledged pause. Adoption must not rewind or seek.
    assertTrue("Adopted position "+adopted+" from "+before,
        adopted>=before && adopted-before<=100);
    assertEquals("new-webview-id", PlaybackService.instance.id);
  }

  /** Invoke separately with -e resumePhase seed, then terminate/reboot the app,
   * then -e resumePhase restore. No in-memory player survives those runs. */
  @Test public void externalHeardRestart() throws Exception {
    String phase=InstrumentationRegistry.getArguments().getString("heardPhase", "");
    Assume.assumeTrue(!phase.isEmpty());
    if(phase.equals("seed")) {
      foregroundApp();seed();connect();controller.getTransportControls().play();
      waitFor("Playing",()->controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
      main(()->{
        HeardJournal journal=PlaybackService.heard(context);
        org.json.JSONArray rows=journal.read("qa-resume-owner"),ids=new org.json.JSONArray();
        for(int i=0;i<rows.length();i++)ids.put(rows.optJSONObject(i).optString("eventId"));
        journal.acknowledge("qa-resume-owner",ids);
        PlaybackService.instance.action("info",call("info",new JSObject().put("episodeId","qa-episode-8")
          .put("title","Cold heard QA").put("lang","es").put("heardCues",heardCues())));
        PlaybackService.instance.action("rate",call("rate",new JSObject().put("value",1)));
      });
      controller.getTransportControls().seekTo(0);
      waitFor("First sealed word",()->PlaybackService.heard(context).read("qa-resume-owner").length()>0);
      controller.getTransportControls().pause();
      waitFor("Paused",()->controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
      main(()->context.getSharedPreferences("qa-heard-restart",0).edit().putString("rows",PlaybackService.heard(context).read("qa-resume-owner").toString()).commit());
    } else {
      assertNull("No surviving service",PlaybackService.instance);
      String expected=context.getSharedPreferences("qa-heard-restart",0).getString("rows","");
      assertFalse(expected.isEmpty());
      assertEquals(expected,PlaybackService.heard(context).read("qa-resume-owner").toString());
      int count=PlaybackService.heard(context).read("qa-resume-owner").length();
      connect();foregroundApp();controller.getTransportControls().play();
      // Do not send metadata/cues again: the cold service must recover them.
      waitFor("Cold cached cues count new playback",()->PlaybackService.heard(context).read("qa-resume-owner").length()>count);
      controller.getTransportControls().pause();
    }
  }

  @Test public void externalProcessRestart() throws Exception {
    String phase=InstrumentationRegistry.getArguments().getString("resumePhase", "");
    Assume.assumeTrue(!phase.isEmpty());
    if (phase.equals("seed")) {
      seed(); connect(); foregroundApp(); playAndPause();
    } else {
      assertNull("No prior in-memory service", PlaybackService.instance);
      connect();
      assertEquals(1, children.size());
      long saved=context.getSharedPreferences(PlaybackCheckpoint.PREFERENCES, 0)
          .getLong(PlaybackCheckpoint.key("qa-resume-owner", "qa-episode-8"), -1);
      assertEquals(saved, controller.getPlaybackState().getPosition());
      assertEquals(PlaybackState.STATE_PAUSED, controller.getPlaybackState().getState());
      foregroundApp(); playAndPause();
    }
  }

  @Test public void normalLoadPersistsEpisodeButPreviewDoesNotReplaceIt() throws Exception {
    seed(); connect(); foregroundApp();
    main(() -> {
      PlaybackService.instance.load(call("load", new JSObject()
          .put("url", "https://localhost/qa-audio.m4a").put("id", "actual-load")
          .put("owner", "qa-resume-owner").put("episodeId", "episode-9").put("startMs", 4000)));
      PlaybackService.instance.action("info", call("info", new JSObject()
          .put("title", "Episode 9").put("artist", "Savi QA").put("episodeId", "episode-9")
          .put("durationMs", 11000)));
    });
    String saved=context.getSharedPreferences(PlaybackResume.PREFERENCES, 0).getString(PlaybackResume.TRACK, "");
    assertEquals("episode-9", PlaybackResume.decode(saved, "qa-resume-owner").episodeId);
    main(() -> PlaybackService.instance.load(call("load", new JSObject()
        .put("url", "https://localhost/qa-audio.m4a").put("id", "preview")
        .put("startMs", 1000).put("endMs", 2000))));
    assertEquals(saved, context.getSharedPreferences(PlaybackResume.PREFERENCES, 0).getString(PlaybackResume.TRACK, ""));
    main(() -> PlaybackService.instance.action("stop", call("stop", new JSObject())));
    assertEquals(saved, context.getSharedPreferences(PlaybackResume.PREFERENCES, 0).getString(PlaybackResume.TRACK, ""));
  }


}
