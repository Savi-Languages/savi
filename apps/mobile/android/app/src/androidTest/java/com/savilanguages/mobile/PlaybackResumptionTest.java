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
import java.util.function.BooleanSupplier;
import org.junit.*;
import org.junit.runner.RunWith;

/** Runs only in the separate synthetic QA app. No personal account data. */
@RunWith(AndroidJUnit4.class)
public class PlaybackResumptionTest {
  private Context context;
  private MediaBrowser browser;
  private MediaController controller;
  private List<MediaBrowser.MediaItem> children;

  @Before public void setup() {
    context=InstrumentationRegistry.getInstrumentation().getTargetContext();
    assertTrue("Never seed a personal app", context.getPackageName().endsWith(".qa"));
  }
  private void main(Runnable action) { InstrumentationRegistry.getInstrumentation().runOnMainSync(action); }
  private void waitFor(String message, BooleanSupplier condition) throws Exception {
    long end=SystemClock.elapsedRealtime()+10_000;
    while (SystemClock.elapsedRealtime()<end) { if (condition.getAsBoolean()) return; Thread.sleep(50); }
    fail(message);
  }
  private void seed() {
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
  private void connect() throws Exception {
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
  private void foregroundApp() throws Exception {
    context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    Thread.sleep(1000);
  }
  private void playAndPause() throws Exception {
    controller.getTransportControls().play();
    waitFor("Native engine must play", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    assertTrue(controller.getPlaybackState().getPosition()>=3900);
    controller.getTransportControls().pause();
    waitFor("Pause must settle", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
    Thread.sleep(300); // Native playback-thread acknowledgement and durable checkpoint.
  }
  private PluginCall call(String method, JSObject data) {
    return new PluginCall(null, "SaviPlayback", "test", method, data) {
      @Override public void resolve() {}
      @Override public void resolve(JSObject value) {}
      @Override public void reject(String message) { throw new AssertionError(message); }
      @Override public void reject(String message, String code) { throw new AssertionError(code + ": " + message); }
    };
  }

  private void queueSuccessor() {
    main(() -> PlaybackService.instance.action("queue", call("queue", new JSObject()
        .put("url", "asset:///public/qa-audio.m4a").put("title", "Next episode")
        .put("episodeId", "qa-next").put("durationMs", 30260))));
  }

  private org.json.JSONArray heardCues() {
    org.json.JSONArray cues=new org.json.JSONArray();
    for(int i=0;i<3;i++)cues.put(new JSObject().put("index",i).put("startMs",i*2000)
        .put("endMs",(i+1)*2000).put("text","gato "+i));
    return cues;
  }

  @Test public void oldUploadsAndActiveCuesSurviveSuccessorChanges() throws Exception {
    String name = "journal-qa-" + UUID.randomUUID() + ".db";
    long old = System.currentTimeMillis() - 31L * 86400000L;
    String id;
    try {
      try (HeardJournal journal = new HeardJournal(context, name)) {
        journal.stage("a", "A", "es", heardCues());
        journal.bind("a", "A", "es");
        journal.sample(0, old, 0, true, 1f);
        journal.sample(1500, old + 1500, 1500, false, 1f);
        id = journal.read("a").getJSONObject(0).getString("eventId");
        journal.stage("a", "B", "es", heardCues());
        journal.stage("a", "C", "es", heardCues());
      }
      try (HeardJournal reopened = new HeardJournal(context, name)) {
        assertEquals(0, reopened.read("b").length());
        org.json.JSONArray ids = new org.json.JSONArray().put(id);
        reopened.acknowledge("b", ids);
        org.json.JSONObject row = reopened.read("a").getJSONObject(0);
        assertEquals(id, row.getString("eventId"));
        assertEquals(old + 1500, row.getLong("occurredAtMs"));
        reopened.acknowledge("a", ids);
        assertEquals(0, reopened.read("a").length());
        reopened.bind("a", "A", "es");
        assertTrue(reopened.tracking("a", "A", "es"));
        reopened.bind("a", "B", "es");
        assertFalse(reopened.tracking("a", "B", "es"));
        reopened.bind("a", "C", "es");
        assertTrue(reopened.tracking("a", "C", "es"));
      }
    } finally {
      context.deleteDatabase(name);
    }
  }

  @Test public void largeMultilingualCuesSurviveAColdResume() throws Exception {
    String name = "journal-qa-" + UUID.randomUUID() + ".db";
    char[] text = new char[15000];
    Arrays.fill(text, '猫');
    org.json.JSONArray cues = new org.json.JSONArray();
    for (int i = 0; i < 50; i++) {
      cues.put(new JSObject().put("index",i).put("startMs",i*2000)
          .put("endMs",(i+1)*2000).put("text",new String(text)));
    }
    try {
      try (HeardJournal journal = new HeardJournal(context, name)) {
        journal.stage("a", "A", "ja", cues);
      }
      try (HeardJournal reopened = new HeardJournal(context, name)) {
        reopened.bind("a", "A", "ja");
        assertTrue(reopened.tracking("a", "A", "ja"));
      }
    } finally {
      context.deleteDatabase(name);
    }
  }

  @Test public void heardWordsSurviveLockedSleepAndJournalReopen() throws Exception {
    foregroundApp();seed();connect();controller.getTransportControls().play();
    waitFor("Playing",()->controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    main(()->{
      HeardJournal journal=PlaybackService.heard(context);
      org.json.JSONArray rows=journal.read("qa-resume-owner"),ids=new org.json.JSONArray();
      for(int i=0;i<rows.length();i++)ids.put(rows.optJSONObject(i).optString("eventId"));
      journal.acknowledge("qa-resume-owner",ids);
      PlaybackService.instance.action("info",call("info",new JSObject().put("episodeId","qa-episode-8")
          .put("title","Heard QA").put("lang","es").put("heardCues",heardCues())));
      PlaybackService.instance.action("rate",call("rate",new JSObject().put("value",1)));
    });
    controller.getTransportControls().seekTo(0);
    long deadline=System.currentTimeMillis()+7500;
    main(()->PlaybackService.instance.action("sleep",call("sleep",new JSObject().put("deadline",deadline))));
    InstrumentationRegistry.getInstrumentation().getUiAutomation().performGlobalAction(2);
    try(android.os.ParcelFileDescriptor ignored=InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand("input keyevent 223")) {}
    waitFor("Locked sleep stops",()->System.currentTimeMillis()>=deadline&&controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
    main(()->{
      HeardJournal journal=PlaybackService.heard(context);
      org.json.JSONArray rows=journal.read("qa-resume-owner");assertEquals(3,rows.length());
      assertEquals(0,journal.read("another-owner").length());
      try(HeardJournal reopened=new HeardJournal(context)) {
        assertEquals(rows.toString(),reopened.read("qa-resume-owner").toString());
        org.json.JSONArray ids=new org.json.JSONArray();
        for(int i=0;i<rows.length();i++)ids.put(rows.optJSONObject(i).optString("eventId"));
        reopened.acknowledge("another-owner",ids);assertEquals(3,reopened.read("qa-resume-owner").length());
        reopened.acknowledge("qa-resume-owner",ids);assertEquals(0,reopened.read("qa-resume-owner").length());
      }
    });
  }

  @Test public void heardAutoNextKeepsEpisodeIdentityWithoutWebView() throws Exception {
    foregroundApp();seed();connect();controller.getTransportControls().play();
    waitFor("Playing",()->controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    main(()->{
      HeardJournal journal=PlaybackService.heard(context);
      org.json.JSONArray rows=journal.read("qa-resume-owner"),ids=new org.json.JSONArray();
      for(int i=0;i<rows.length();i++)ids.put(rows.optJSONObject(i).optString("eventId"));
      journal.acknowledge("qa-resume-owner",ids);
      org.json.JSONArray tail=new org.json.JSONArray().put(new JSObject().put("index",9).put("startMs",26000).put("endMs",30000).put("text","perro"));
      PlaybackService.instance.action("info",call("info",new JSObject().put("episodeId","qa-episode-8")
          .put("title","First").put("lang","es").put("heardCues",tail)));
      PlaybackService.instance.action("rate",call("rate",new JSObject().put("value",2)));
      PlaybackService.instance.action("queue",call("queue",new JSObject().put("url","asset:///public/qa-audio.m4a")
          .put("episodeId","qa-heard-next").put("title","Next").put("lang","es").put("heardCues",heardCues())));
    });
    controller.getTransportControls().seekTo(25000);
    long deadline=System.currentTimeMillis()+7000;
    main(()->PlaybackService.instance.action("sleep",call("sleep",new JSObject().put("deadline",deadline))));
    InstrumentationRegistry.getInstrumentation().getUiAutomation().performGlobalAction(2);
    waitFor("Next episode",()->"Next".equals(controller.getMetadata().getString(android.media.MediaMetadata.METADATA_KEY_TITLE)));
    waitFor("Sleep after next",()->System.currentTimeMillis()>=deadline&&controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
    main(()->{
      org.json.JSONArray rows=PlaybackService.heard(context).read("qa-resume-owner");
      assertEquals(4,rows.length());
      assertEquals("episode:qa-episode-8:line:9",rows.optJSONObject(0).optString("source"));
      for(int i=1;i<4;i++)assertEquals("episode:qa-heard-next:line:"+(i-1),rows.optJSONObject(i).optString("source"));
    });
  }

  @Test public void invalidCuesDoNotBreakMetadataOrSuccessor() throws Exception {
    foregroundApp();seed();connect();controller.getTransportControls().play();
    waitFor("Playing",()->controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    org.json.JSONArray invalid=new org.json.JSONArray().put(new JSObject().put("index",0)
        .put("startMs",500).put("endMs",100).put("text","invalid"));
    main(()->{
      PlaybackService.instance.action("info",call("info",new JSObject().put("episodeId","qa-episode-8")
          .put("title","Valid metadata despite cues").put("lang","es").put("heardCues",invalid)));
      PlaybackService.instance.action("info",call("info",new JSObject().put("episodeId","qa-episode-8")
          .put("title","Valid metadata despite cues").put("lang","es").put("heardCues",heardCues())));
      assertTrue(PlaybackService.heard(context).tracking("qa-resume-owner","qa-episode-8","es"));
      PlaybackService.instance.action("queue",call("queue",new JSObject().put("url","asset:///public/qa-audio.m4a")
          .put("episodeId","qa-invalid-cues-next").put("title","Successor despite cues").put("lang","es").put("heardCues",invalid)));
      assertTrue("Bad successor must not suspend current tracking",PlaybackService.heard(context).tracking("qa-resume-owner","qa-episode-8","es"));
    });
    assertEquals("Valid metadata despite cues",controller.getMetadata().getString(android.media.MediaMetadata.METADATA_KEY_TITLE));
    controller.getTransportControls().seekTo(29500);
    waitFor("Successor must survive invalid cues",()->"Successor despite cues".equals(controller.getMetadata().getString(android.media.MediaMetadata.METADATA_KEY_TITLE)));
  }

  @Test public void heardJournalBoundsOldEventsCountsAndUtf8Bytes() throws Exception {
    // QA-only database. Exercise production pruning with deterministic rows,
    // avoiding thousands of wall-clock audio plays.
    try(HeardJournal journal=new HeardJournal(context)) {
      android.database.sqlite.SQLiteDatabase db=journal.getWritableDatabase();
      db.delete("events",null,null);long now=System.currentTimeMillis();
      db.beginTransaction();
      try {
        for(int i=0;i<5100;i++) {
          android.content.ContentValues v=new android.content.ContentValues();
          v.put("id","bounds-"+i);v.put("owner",i<3000?"bounds-a":"bounds-b");
          v.put("created",i==0?now-31L*86400000L:now+i);
          v.put("payload",new JSObject().put("eventId","bounds-"+i).put("text","猫").toString());
          db.insertOrThrow("events",null,v);
        }
        db.setTransactionSuccessful();
      } finally {db.endTransaction();}
      journal.read("bounds-a");
      assertEquals(2500,android.database.DatabaseUtils.longForQuery(db,"SELECT count(*) FROM events WHERE owner='bounds-a'",null));
      assertEquals(0,android.database.DatabaseUtils.longForQuery(db,"SELECT count(*) FROM events WHERE id='bounds-0'",null));
      assertTrue(android.database.DatabaseUtils.longForQuery(db,"SELECT count(*) FROM events",null)<=5000);
      db.delete("events",null,null);
      db.beginTransaction();
      try {
        for(int i=0;i<600;i++) {
          android.content.ContentValues v=new android.content.ContentValues();
          v.put("id","bytes-"+i);v.put("owner","bounds-a");v.put("created",now+i);
          v.put("payload",new JSObject().put("eventId","bytes-"+i).put("text",String.join("",Collections.nCopies(16000,"猫"))).toString());
          db.insertOrThrow("events",null,v);
        }
        db.setTransactionSuccessful();
      } finally {db.endTransaction();}
      journal.read("bounds-a");
      assertTrue(android.database.DatabaseUtils.longForQuery(db,"SELECT sum(length(CAST(payload AS BLOB))) FROM events",null)<=16777216);
      assertEquals(1,android.database.DatabaseUtils.longForQuery(db,"SELECT count(*) FROM events WHERE id='bytes-599'",null));
      db.delete("events",null,null);
    }
  }

  @Test public void heardJournalColdReopenRetainsIdsAndCachedCues() throws Exception {
    String owner="heard-cold-"+UUID.randomUUID();String first;
    try(HeardJournal journal=new HeardJournal(context)) {
      journal.stage(owner,"episode","es",heardCues());journal.bind(owner,"episode","es");
      long wall=System.currentTimeMillis();
      for(int i=0;i<=20;i++)journal.sample(i*100,wall+i*100,i*100,true,1);
      first=journal.read(owner).toString();assertEquals(1,journal.read(owner).length());
    }
    try(HeardJournal reopened=new HeardJournal(context)) {
      assertEquals(first,reopened.read(owner).toString());
      reopened.bind(owner,"episode","es");
      long wall=System.currentTimeMillis();
      for(int i=0;i<=20;i++)reopened.sample(i*100,wall+i*100,2000+i*100,true,1);
      assertEquals(2,reopened.read(owner).length());
      assertNotEquals(reopened.read(owner).optJSONObject(0).optString("eventId"),reopened.read(owner).optJSONObject(1).optString("eventId"));
    }
  }

  @Test public void listeningTimeSurvivesBackgroundSleepAndJournalReopen() throws Exception {
    foregroundApp(); seed(); connect();
    controller.getTransportControls().play();
    waitFor("Playing", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PLAYING);
    main(() -> {
      ListeningJournal journal=PlaybackService.listening(context);
      org.json.JSONArray existing=journal.read("qa-resume-owner"), ids=new org.json.JSONArray();
      for(int i=0;i<existing.length();i++) ids.put(existing.optJSONObject(i).optString("id"));
      journal.acknowledge("qa-resume-owner",ids);
      PlaybackService.instance.action("info",call("info",new JSObject()
          .put("episodeId","qa-episode-8").put("title","Listening test").put("lang","ja")));
      PlaybackService.instance.action("sleep",call("sleep",new JSObject().put("deadline",System.currentTimeMillis()+8000)));
    });
    InstrumentationRegistry.getInstrumentation().getUiAutomation().performGlobalAction(2);
    waitFor("Sleep must pause", () -> controller.getPlaybackState().getState()==PlaybackState.STATE_PAUSED);
    main(() -> {
      org.json.JSONArray rows=PlaybackService.listening(context).read("qa-resume-owner");
      assertEquals(1,rows.length());
      long heard=rows.optJSONObject(0).optLong("engagedMs");
      assertTrue("Must credit actual background listening: "+heard,heard>=6500&&heard<=8500);
      assertEquals("relisten:qa-episode-8",rows.optJSONObject(0).optString("source"));
      assertEquals(0,PlaybackService.listening(context).read("another-owner").length());
      // Finalized sessions remain byte-identical until explicitly acknowledged,
      // including after constructing a journal from its disk representation.
      ListeningJournal reopened=new ListeningJournal(context);
      assertEquals(rows.toString(),reopened.read("qa-resume-owner").toString());
    });
  }

  @Test public void listeningCrashCheckpointBecomesOneImmutableSession() {
    main(() -> {
      String owner="journal-crash-"+UUID.randomUUID();
      ListeningJournal before=new ListeningJournal(context);
      before.identity(owner,"episode","ja");
      for(int n=0;n<=100;n++) before.sample(n*100,1_000_000+n*100,n*100,true,1);
      // No finish/onDestroy call: reconstruct only from the saved checkpoint.
      ListeningJournal after=new ListeningJournal(context);
      org.json.JSONArray rows=after.read(owner);
      assertEquals(1,rows.length());
      assertEquals(10_000,rows.optJSONObject(0).optLong("engagedMs"));
      assertEquals(rows.toString(),new ListeningJournal(context).read(owner).toString());
      org.json.JSONArray ids=new org.json.JSONArray().put(rows.optJSONObject(0).optString("id"));
      after.acknowledge("wrong-owner",ids);
      assertEquals(rows.toString(),after.read(owner).toString());
      after.acknowledge(owner,ids);
      assertEquals(0,new ListeningJournal(context).read(owner).length());
    });
  }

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

  @After public void cleanup() throws Exception {
    releaseService();
  }

  private void releaseService() throws Exception {
    if (controller != null) controller.getTransportControls().pause();
    main(() -> { if (browser != null) browser.disconnect(); });
    context.stopService(new Intent(context, PlaybackService.class));
    waitFor("Service released", () -> PlaybackService.instance==null);
    browser=null;
    controller=null;
  }
}
