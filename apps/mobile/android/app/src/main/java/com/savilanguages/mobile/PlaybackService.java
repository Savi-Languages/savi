package com.savilanguages.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.*;
import android.media.session.*;
import android.os.*;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import com.getcapacitor.*;
import java.util.function.Consumer;

@androidx.annotation.OptIn(markerClass = UnstableApi.class)
public class PlaybackService extends PlaybackServiceTransport {
  public static PlaybackService instance;
  public static Consumer<JSObject> events;

  /** Called on actual account changes, not Activity teardown or backgrounding. */
  static void selectOwner(Context context, String selected) {
    SharedPreferences prefs=context.getSharedPreferences(PlaybackResume.PREFERENCES, Context.MODE_PRIVATE);
    if (selected.equals(prefs.getString(PlaybackResume.OWNER, ""))) return;
    PlaybackService active=instance;
    if (active != null) active.stopPlayback(false, false);
    else PausedMediaCard.dismiss(context);
    prefs.edit().putString(PlaybackResume.OWNER, selected)
        .remove(PlaybackResume.TRACK).remove(PlaybackResume.NEXT).commit();
    if (active != null) active.notifyChildrenChanged(PlaybackResume.ROOT);
  }

  static JSObject retiredSnapshot(Context context, PlaybackResume saved) {
    SharedPreferences prefs=context.getSharedPreferences(PlaybackCheckpoint.PREFERENCES, 0);
    long cursor=resumeCursor(prefs, saved.owner, saved.episodeId, saved.id);
    long position=cursor < 0 ? prefs.getLong(PlaybackResume.END_POSITION, saved.duration) : cursor;
    return new JSObject().put("id", saved.id).put("episodeId", saved.episodeId)
        .put("position", position / 1000d).put("duration", saved.duration / 1000d)
        .put("playing", false).put("ready", true).put("ended", cursor == PlaybackResume.COMPLETED);
  }

  JSObject checkpoint(String wantedOwner, String wantedEpisode) {
    wantedOwner = wantedOwner == null ? "" : wantedOwner;
    wantedEpisode = wantedEpisode == null ? "" : wantedEpisode;
    String selectedOwner=resumePreferences().getString(PlaybackResume.OWNER, "");
    if (!PlaybackCheckpoint.canRead(selectedOwner, wantedOwner)) {
      JSObject unavailable = new JSObject();
      unavailable.put("found", false);
      unavailable.put("positionMs", 0);
      return unavailable;
    }
    if (wantedOwner.equals(owner) && wantedEpisode.equals(episodeId) && player != null && ready)
      saveCheckpoint(true);
    SharedPreferences saved = checkpoints();
    String key = PlaybackCheckpoint.key(wantedOwner, wantedEpisode);
    JSObject result = new JSObject();
    result.put("found", saved.contains(key));
    result.put("positionMs", saved.getLong(key, 0));
    return result;
  }

  @Override
  public void onCreate() {
    super.onCreate();
    instance = this;
    openSystemSession();
    timer.post(tick);
  }

  public void load(PluginCall call) {
    try {
      String raw = call.getString("url"), next = call.getString("id");
      if (raw == null || next == null) throw new Exception();
      String requestedOwner=call.getString("owner", "");
      String requestedEpisode=call.getString("episodeId", "");
      if (!requestedOwner.isEmpty() && !requestedOwner.equals(resumePreferences().getString(PlaybackResume.OWNER, "")))
        { call.reject("Account changed"); return; }
      // A notification can resume audio before the WebView exists. Adopt the
      // live clock instead of resetting or pausing it when the app opens.
      if (restoredFromSystem && player != null && owner.equals(requestedOwner)
          && episodeId.equals(requestedEpisode)) {
        adoptedResumePositionMs=player.getCurrentPosition();
        // The new bridge stages its own successor after resolving the library.
        if (!id.equals(next)) queued=null;
        id=next; restoredFromSystem=false; saveResume();
        call.resolve(); publish(null); return;
      }
      queued=null;advancingQueued=false;awaitingSuccessor=false;
      releasePlayer();
      adoptedResumePositionMs=null;
      id = next;
      lang="";
      owner=call.getString("owner","");
      episodeId=call.getString("episodeId","");
      if(owner==null)owner="";
      if(episodeId==null)episodeId="";
      lastCheckpointAt=-1;
      title="Soak";artist="Soak";artworkUri="";art=null;artUri="";catalogDurationMs=0;lineStarts=new long[0];
      ended = false;
      endMs = call.getDouble("endMs", -1d).longValue();
      long start = call.getDouble("startMs", 0d).longValue();
      if (call.getData().has("mixStartMs")) {
        mixStartMs = call.getDouble("mixStartMs", -1d).longValue();
        if (mixStartMs < 0 || mixStartMs >= endMs)
          throw new IllegalArgumentException("Invalid mix bounds");
        start = PlaybackSeek.target(start, C.TIME_UNSET, mixStartMs, endMs);
      }
      prepare(playbackUri(raw),start,false);
      restoredFromSystem=false;
      session.setActive(true);
      call.resolve();
    } catch (Exception e) {
      if (getPackageName().endsWith(".qa"))
        android.util.Log.e("SaviQAMedia", "Native load failed", e);
      call.reject("Download this recording before playback");
      publish("Recording could not load");
      releasePlayer();
      stopForeground(STOP_FOREGROUND_REMOVE);
      stopSelf();
    }
  }

  static PlaybackResume readSuccessor(Context context, PluginCall call,
      String owner, String episodeId, String id, float speed) throws Exception {
    String uri=playbackUri(context, call.getString("url", "")).toString();
    Double duration=call.getDouble("durationMs",0d);
    org.json.JSONArray starts=call.getArray("lineStartsMs",new JSArray());
    java.util.ArrayList<Long> clean=new java.util.ArrayList<>();
    for(int n=0;n<Math.min(starts.length(),10000);n++) {
      double value=starts.optDouble(n,-1);
      if(Double.isFinite(value)&&value>=0)clean.add((long)value);
    }
    PlaybackResume next=new PlaybackResume(owner, call.getString("episodeId",""), id,
        uri, call.getString("title","Soak"), call.getString("artist","Soak"),
        call.getString("artworkUrl",""),
        duration==null||!Double.isFinite(duration)||duration<0?0:duration.longValue(),
        speed, clean.stream().distinct().sorted().mapToLong(Long::longValue).toArray());
    next.lang=call.getString("lang","");
    if(call.getData().has("heardCues"))
      stageSuccessorHeard(context,owner,episodeId,next.episodeId,next.lang,
          call.getArray("heardCues",new JSArray()));
    return next;
  }

  public void action(String action, PluginCall call) {
    try {
      switch (action) {
        case "info":
          // Only load and native advancement can switch an identified track.
          if (!episodeId.isEmpty() &&
              !episodeId.equals(call.getString("episodeId", ""))) break;
          sampleListening();
          lang=call.getString("lang","");
          awaitingSuccessor=call.getBoolean("hasSuccessor", false);
          if (!awaitingSuccessor) waitingForFile=false;
          title=call.getString("title","Soak");
          String episode=call.getString("episodeId","");
          episodeId=episode==null?"":episode;
          String show=call.getString("artist","");
          artist=show==null||show.isEmpty()?"Soak":show;
          String art=call.getString("artworkUrl","");
          artworkUri=art==null?"":art;
          Double known=call.getDouble("durationMs",0d);
          catalogDurationMs=known==null||!Double.isFinite(known)||known<0?0:known.longValue();
          org.json.JSONArray starts=call.getArray("lineStartsMs",new JSArray());
          java.util.ArrayList<Long> clean=new java.util.ArrayList<>();
          for(int n=0;n<Math.min(starts.length(),10000);n++) {
            double value=starts.optDouble(n,-1);
            if(Double.isFinite(value)&&value>=0)clean.add((long)value);
          }
          lineStarts=clean.stream().distinct().sorted().mapToLong(Long::longValue).toArray();
          if(call.getData().has("heardCues")) {
            if(stageHeard(owner,episodeId,lang,call.getArray("heardCues",new JSArray()))) {
              try {heard(this).bind(owner,episodeId,lang);}catch(RuntimeException unavailable){heardFailed();}
            }
          }
          metadata();updateNotification();publish(null);saveResume();
          break;
        case "queue":
          String raw=call.getString("url","");
          if (raw == null || raw.isEmpty()) {
            String target = call.getString("episodeId", "");
            if (!target.isEmpty() && target.equals(episodeId)) {
              call.resolve(snapshot(null));
              return;
            }
            if (queued != null &&
                (target.isEmpty() || target.equals(queued.episodeId))) {
              queued = null;
              saveResume();
            }
            break;
          }
          queued=readSuccessor(this, call, owner, episodeId, id, speed);
          saveResume();
          // A slow download can finish after the decoder's one-shot ENDED
          // callback. Resume the handoff only while play intent is still live.
          if (waitingForFile && endMs < 0 &&
              (sleepDeadline < 0 || System.currentTimeMillis() < sleepDeadline)) startSuccessor();
          else scheduleAdvance(player);
          break;
        case "next":navigate(true);break;
        case "previous":navigate(false);break;
        case "play":
          play();
          break;
        case "pause":
          pause();
          break;
        case "seek":
          double seconds = Math.max(0, call.getDouble("position", 0d));
          seek((long) (seconds * 1000), false);
          break;
        case "rate":
          sampleListening();
          speed = call.getDouble("value", 1d).floatValue();
          if (player != null) player.setPlaybackSpeed(speed);
          sampleListening();
          saveResume();
          break;
        case "boundary":
          setBoundary(call.getDouble("endMs", -1d).longValue());
          break;
        case "sleep":
          // JSON epoch milliseconds arrive as Long. Capacitor getDouble only
          // accepts Integer/Float/Double and silently returns its fallback.
          sleepDeadline = PlaybackDeadline.read(call.getData().opt("deadline"));
          break;
        case "stop":
          // Review replaces short-lived clip objects on replay/card changes.
          // Release the old decoder and notification, but do not queue service
          // destruction behind the replacement load. The idle, non-foreground
          // service is reclaimable by Android; explicit player dismissal still
          // retires it, as does the system media-session Stop action.
          stopPlayback(true, !call.getBoolean("keepService", false));
          break;
      }
      call.resolve();
    } catch (Exception e) {
      call.reject("Playback action failed");
    }
  }

  JSObject snapshot(String error) {
    JSObject data = new JSObject();
    long engineDuration=player != null && ready ? player.getDuration() : C.TIME_UNSET;
    data.put("id", id);
    long position = player != null && ready ? player.getCurrentPosition() : 0;
    if (player == null && PlaybackCheckpoint.validIdentity(owner, episodeId))
      position = pausedPosition();
    data.put("position", position / 1000d);
    if (mixStartMs >= 0) data.put("mixSeek", mixSeek);
    data.put("duration", PlaybackDuration.milliseconds(engineDuration, catalogDurationMs) / 1000d);
    data.put("playing", player != null && ready && player.isPlaying());
    data.put("ended", ended);
    data.put("ready", ready);
    data.put("episodeId", episodeId);
    data.put("heardTracking", heardJournal!=null&&heardJournal.tracking(owner,episodeId,lang));
    if (adoptedResumePositionMs != null) data.put("resumePositionMs", adoptedResumePositionMs);
    if (error != null) data.put("error", error);
    return data;
  }

  void status(PluginCall call) {
    call.resolve(snapshot(null));
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    if(intent!=null) {
      String action=intent.getAction();
      if (action == null || "resume".equals(action)) ensureForeground();
      if (PausedMediaCard.PLAY.equals(action)) {
        // Even a stale card must satisfy Android's foreground start deadline.
        if (!foreground) ensureForeground();
        if (player == null && resumable() == null) stopPlayback(false);
        else play();
      } else if ("pause".equals(action)) pause();
      else if ("play".equals(action)) play();
      else if(ready && player!=null && "rewind".equals(action))
        seek(player.getCurrentPosition()-10000);
      else if(ready && player!=null && "forward".equals(action))
        seek(player.getCurrentPosition()+10000);
      else if("next".equals(action))navigate(true);else if("previous".equals(action))navigate(false);
    }
    return START_NOT_STICKY;
  }

  @Override
  public void onDestroy() {
    unregisterReceiver(noisy);
    timer.removeCallbacks(tick);
    releasePlayer();
    PausedMediaCard.retire(this);
    getSystemService(AudioManager.class).abandonAudioFocusRequest(focus);
    instance = null;
    super.onDestroy();
  }

  @Override public void onTaskRemoved(Intent rootIntent) {
    if (player == null || !player.getPlayWhenReady()) {
      saveCheckpoint(true);
      stopForeground(STOP_FOREGROUND_DETACH); foreground=false;
      stopSelf();
    }
    super.onTaskRemoved(rootIntent);
  }
}
