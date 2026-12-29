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

/** Playback journals across process, ownership, and media changes. */
@RunWith(AndroidJUnit4.class)
public class PlaybackJournalsTest extends PlaybackTestFixture {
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

}
