package com.savilanguages.mobile;

import android.app.*;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.*;
import android.media.session.*;
import android.os.*;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import com.getcapacitor.*;
import java.util.function.Consumer;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

@androidx.annotation.OptIn(markerClass = UnstableApi.class)
public class PlaybackService extends Service {
  public static PlaybackService instance;
  public static Consumer<JSObject> events;
  public String id = "";
  private ExoPlayer player;
  private MediaSession session;
  private boolean ready = false, ended = false;
  private long endMs = -1, sleepDeadline = -1;
  private long lastCheckpointAt = -1;
  private float speed = 1;
  private String owner="";
  private String title="Savi";
  private String artist="Savi";
  /** The library route to restore when the learner taps Android's Now Playing
   * notification. This is deliberately the episode id, not the random native
   * player id that changes every time a source is loaded. */
  private String episodeId="";
  /** Show artwork for Now Playing, or "" when the library resolved none.
   *  Decoration only: the lock screen simply draws no art without it. */
  private String artworkUri="";
  /** SystemUI does not fetch remote art URIs — it draws METADATA_KEY_ALBUM_ART,
   *  a Bitmap — so the URI above is resolved once per episode off the main
   *  thread. `artUri` records which URI `art` belongs to, so a stale fetch
   *  landing after the user opened another episode is discarded. */
  private Bitmap art;
  private String artUri="";
  private static final java.util.concurrent.ExecutorService ARTWORK =
      java.util.concurrent.Executors.newSingleThreadExecutor();
  /** The duration the library already knows for this episode. Our fragmented
   *  MP4 captures carry no mehd box, so ExoPlayer never resolves one itself. */
  private long catalogDurationMs=0;
  private long[] lineStarts=new long[0];
  /** One fully materialized successor lets Media3 cross an episode boundary
   *  even while Android has frozen the WebView behind the lock screen. */
  private QueuedTrack queued;
  private boolean advancingQueued=false;
  private static final class QueuedTrack {
    final android.net.Uri uri;
    final String title,artist,episodeId,artworkUri;
    final long durationMs;
    final long[] lineStarts;
    QueuedTrack(android.net.Uri uri,String title,String artist,String episodeId,
        String artworkUri,long durationMs,long[] lineStarts) {
      this.uri=uri;this.title=title;this.artist=artist;this.episodeId=episodeId;
      this.artworkUri=artworkUri;this.durationMs=durationMs;this.lineStarts=lineStarts;
    }
  }
  private boolean notifiedPlaying=false;
  private final Handler timer = new Handler(Looper.getMainLooper());
  private AudioFocusRequest focus;
  private final android.content.BroadcastReceiver noisy =
      new android.content.BroadcastReceiver() {
        @Override
        public void onReceive(android.content.Context context, Intent intent) {
          pause();
        }
      };

  private SharedPreferences checkpoints() {
    return getSharedPreferences(PlaybackCheckpoint.PREFERENCES, Context.MODE_PRIVATE);
  }

  private void saveCheckpoint(boolean force) {
    if (player == null || !ready || !PlaybackCheckpoint.validIdentity(owner, episodeId)) return;
    long now = SystemClock.elapsedRealtime();
    if (!force && lastCheckpointAt >= 0 && now - lastCheckpointAt < 5_000) return;
    long duration = PlaybackDuration.milliseconds(player.getDuration(), catalogDurationMs);
    long position = PlaybackCheckpoint.position(
        player.getCurrentPosition(),
        duration,
        player.getPlaybackState() == Player.STATE_ENDED);
    SharedPreferences.Editor edit = checkpoints().edit()
        .putLong(PlaybackCheckpoint.key(owner, episodeId), position);
    if (force) edit.commit(); else edit.apply();
    lastCheckpointAt = now;
  }

  JSObject checkpoint(String wantedOwner, String wantedEpisode) {
    wantedOwner = wantedOwner == null ? "" : wantedOwner;
    wantedEpisode = wantedEpisode == null ? "" : wantedEpisode;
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
    androidx.core.content.ContextCompat.registerReceiver(
        this,
        noisy,
        new android.content.IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
        androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED);
    NotificationManager nm = getSystemService(NotificationManager.class);
    nm.createNotificationChannel(
        new NotificationChannel(
            "savi-playback", "Savi playback", NotificationManager.IMPORTANCE_LOW));
    session = new MediaSession(this, "Savi");
    session.setCallback(
        new MediaSession.Callback() {
          @Override public void onSeekTo(long position){seek(position);}
          @Override public void onSkipToNext(){navigate(true);}
          @Override public void onSkipToPrevious(){navigate(false);}
          @Override public void onFastForward(){if(player!=null)seek(player.getCurrentPosition()+10000);}
          @Override public void onRewind(){if(player!=null)seek(player.getCurrentPosition()-10000);}
          @Override
          public void onPause() {
            pause();
          }

          @Override
          public void onPlay() {
            play();
          }
        });
    session.setActive(true);
    AudioAttributes attributes =
        new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();
    focus =
        new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attributes)
            .setOnAudioFocusChangeListener(
                change -> {
                  if (change < 0) pause();
                })
            .build();
    startForeground(4031, notification());
    timer.post(tick);
  }

  private Notification notification() {
    boolean playing=player!=null&&ready&&player.isPlaying();
    PendingIntent toggle=command(0,playing?"pause":"play");
    PendingIntent open =
        PendingIntent.getActivity(
            this,
            1,
            openPlayerIntent(),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    Notification.Builder note = new Notification.Builder(this, "savi-playback")
        .setContentTitle(title)
        // The show, not the generic "Episode playback" — this line is the only
        // place the notification could say what is actually playing.
        .setContentText(artist)
        .setSmallIcon(android.R.drawable.ic_media_play);
    if(art!=null&&artUri.equals(artworkUri))note.setLargeIcon(art);
    return note
        .setContentIntent(open)
        .setOngoing(player != null && ready && player.isPlaying())
        .addAction(
            new Notification.Action.Builder(playing?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play, playing?"Pause":"Play", toggle)
                .build())
        .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous,"Previous line",command(2,"previous")).build())
        .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next,"Next line",command(3,"next")).build())
        .setStyle(
            new Notification.MediaStyle()
                .setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(1,0,2))
        .build();
  }

  private Intent openPlayerIntent() {
    Intent intent = new Intent(this, MainActivity.class).setAction(Intent.ACTION_VIEW);
    if (!episodeId.isEmpty())
      intent.setData(
          new android.net.Uri.Builder()
              .scheme("savi")
              .authority("player")
              .appendQueryParameter("episode", episodeId)
              .build());
    return intent;
  }

  // Media-session notifications are exempt from POST_NOTIFICATIONS on Android13+.
  // https://developer.android.com/develop/ui/views/notifications/notification-permission#exemptions
  @android.annotation.SuppressLint("NotificationPermission")
  private void updateNotification(){getSystemService(NotificationManager.class).notify(4031,notification());}
  private PendingIntent command(int request,String action) {
    return PendingIntent.getService(this,request,new Intent(this,PlaybackService.class).setAction(action),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
  }
  private void seek(long position) {
    if(player==null||!ready)return;
    ended=false;
    player.seekTo(PlaybackSeek.target(position,player.getDuration()));
  }
  private void navigate(boolean next) {
    if(player==null||!ready)return;
    long target=next?LineNavigation.next(lineStarts,player.getCurrentPosition()):LineNavigation.previous(lineStarts,player.getCurrentPosition());
    if(target>=0)seek(target);
  }
  /** The lock screen names the show, and falls back to the catalog duration
   *  the library already knows when the engine cannot read one. */
  private void metadata() {
    long engine=player!=null&&ready?player.getDuration():C.TIME_UNSET;
    long duration=PlaybackDuration.milliseconds(engine,catalogDurationMs);
    MediaMetadata.Builder meta=new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE,title)
      .putString(MediaMetadata.METADATA_KEY_ARTIST,artist)
      .putLong(MediaMetadata.METADATA_KEY_DURATION,Math.max(0,duration));
    if(!artworkUri.isEmpty()) {
      meta.putString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI,artworkUri)
        .putString(MediaMetadata.METADATA_KEY_ART_URI,artworkUri);
      if(art!=null&&artUri.equals(artworkUri))
        meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART,art);
      else fetchArtwork(artworkUri);
    }
    session.setMetadata(meta.build());
  }
  /** Resolve a poster URL to a Bitmap once, off the main thread. Artwork is
   *  decoration: every failure path leaves `art` null and Now Playing simply
   *  draws none, so nothing here can interrupt playback. */
  private void fetchArtwork(final String uri) {
    if(uri.equals(artUri))return; // Already fetched, or already in flight.
    artUri=uri;
    ARTWORK.execute(() -> {
      Bitmap loaded=null;
      try {
        java.net.HttpURLConnection c=(java.net.HttpURLConnection)new java.net.URL(uri).openConnection();
        c.setConnectTimeout(10000);c.setReadTimeout(10000);
        try(java.io.InputStream in=c.getInputStream()) {
          BitmapFactory.Options o=new BitmapFactory.Options();
          // Lock-screen art is a thumbnail; a full TMDB poster is wasted heap.
          o.inSampleSize=2;
          loaded=BitmapFactory.decodeStream(in,null,o);
        } finally { c.disconnect(); }
      } catch(Throwable ignored) {}
      final Bitmap result=loaded;
      if(result==null)return;
      timer.post(() -> {
        // Discard a fetch the user has already navigated away from.
        if(!uri.equals(artworkUri))return;
        art=result;
        metadata();
        updateNotification();
      });
    });
  }

  private final Runnable tick =
      new Runnable() {
        public void run() {
          if (player != null && ready) {
            boolean wasPlaying = player.isPlaying();
            if (sleepDeadline >= 0 && System.currentTimeMillis() >= sleepDeadline) {
              sleepDeadline = -1;
              pause();
            }
            if (endMs >= 0 && player.isPlaying() && player.getCurrentPosition() >= endMs) {
              ended = true;
              player.pause();
            }
            // Paused positions do not change. Keep the native deadline check,
            // but do not force the WebView/React tree to update 20 times/sec.
            if (wasPlaying) {
              saveCheckpoint(false);
              publish(null);
            }
          }
          timer.postDelayed(this, 50);
        }
      };

  private android.net.Uri playbackUri(String raw) throws Exception {
    int marker = raw.indexOf("/_capacitor_file_");
    if (marker >= 0 || raw.startsWith("file:")) {
      String path = marker >= 0
          ? android.net.Uri.decode(raw.substring(marker + "/_capacitor_file_".length()))
          : android.net.Uri.parse(raw).getPath();
      return android.net.Uri.fromFile(AudioSandbox.resolve(getApplicationInfo().dataDir, path));
    }
    if (getPackageName().endsWith(".qa")
        && "/qa-audio.m4a".equals(android.net.Uri.parse(raw).getPath()))
      return android.net.Uri.parse("asset:///public/qa-audio.m4a");
    throw new Exception();
  }

  private ExoPlayer prepare(android.net.Uri uri,long start,boolean autoPlay) {
    final ExoPlayer candidate = new ExoPlayer.Builder(this).build();
    player = candidate;
    candidate.setWakeMode(C.WAKE_MODE_LOCAL);
    candidate.setAudioAttributes(new androidx.media3.common.AudioAttributes.Builder()
        .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), false);
    candidate.addListener(new Player.Listener() {
      @Override public void onPlaybackStateChanged(int state) {
        if (player != candidate) return;
        if (state == Player.STATE_ENDED && queued != null && !advancingQueued) {
          advancingQueued=true;
          timer.post(() -> advanceQueued(candidate));
          return;
        }
        if (state == Player.STATE_READY || state == Player.STATE_ENDED) {
          ready = true;
          metadata();
          if (state == Player.STATE_ENDED) {
            ended = true;
            saveCheckpoint(true);
          }
          publish(null);
        }
      }
      @Override public void onIsPlayingChanged(boolean playing) {
        if (player == candidate && ready) publish(null);
      }
      @Override public void onPositionDiscontinuity(
          Player.PositionInfo oldPosition, Player.PositionInfo newPosition, int reason) {
        if (player == candidate && ready) {
          saveCheckpoint(true);
          publish(null);
        }
      }
      @Override public void onPlayerError(PlaybackException error) {
        if (player != candidate) return;
        ready = false;
        publish("Recording could not be decoded");
        releasePlayer();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
      }
    });
    // Preparing at the initial position keeps ready=false until that seek
    // has resolved, so an early Play cannot leak audio from the beginning.
    candidate.setMediaItem(MediaItem.fromUri(uri), Math.max(0, start));
    candidate.setPlaybackSpeed(speed);
    candidate.prepare();
    if(autoPlay)candidate.play();
    return candidate;
  }

  private void advanceQueued(ExoPlayer completed) {
    if(player!=completed||queued==null){advancingQueued=false;return;}
    QueuedTrack next=queued;queued=null;
    releasePlayer();
    title=next.title;artist=next.artist;episodeId=next.episodeId;
    artworkUri=next.artworkUri;art=null;artUri="";
    catalogDurationMs=next.durationMs;lineStarts=next.lineStarts;
    ended=false;endMs=-1;advancingQueued=false;
    metadata();updateNotification();
    getSystemService(AudioManager.class).requestAudioFocus(focus);
    prepare(next.uri,0,true);
  }

  public void load(PluginCall call) {
    try {
      String raw = call.getString("url"), next = call.getString("id");
      if (raw == null || next == null) throw new Exception();
      queued=null;advancingQueued=false;
      releasePlayer();
      id = next;
      owner=call.getString("owner","");
      episodeId=call.getString("episodeId","");
      if(owner==null)owner="";
      if(episodeId==null)episodeId="";
      lastCheckpointAt=-1;
      title="Savi";artist="Savi";artworkUri="";art=null;artUri="";catalogDurationMs=0;lineStarts=new long[0];
      ended = false;
      endMs = call.getDouble("endMs", -1d).longValue();
      long start = call.getDouble("startMs", 0d).longValue();
      prepare(playbackUri(raw),start,false);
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

  private void play() {
    if (player == null || !ready) return;
    if (getSystemService(AudioManager.class).requestAudioFocus(focus)
        != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return;
    if (player.getPlaybackState() == Player.STATE_ENDED) player.seekTo(0);
    ended = false;
    player.setPlaybackSpeed(speed);
    player.play();
    publish(null);
  }

  public void pauseForSpeech(){pause();}
  private void pause() {
    // A seek can buffer while playWhenReady is still true. Pause must also
    // cancel that pending playback when audio focus/headphones are lost.
    if (player != null) player.pause();
    saveCheckpoint(true);
    publish(null);
  }

  public void action(String action, PluginCall call) {
    try {
      switch (action) {
        case "info":
          title=call.getString("title","Savi");
          String episode=call.getString("episodeId","");
          episodeId=episode==null?"":episode;
          String show=call.getString("artist","");
          artist=show==null||show.isEmpty()?"Savi":show;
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
          metadata();updateNotification();publish(null);
          break;
        case "queue":
          String raw=call.getString("url","");
          if(raw==null||raw.isEmpty()){queued=null;break;}
          String queuedTitle=call.getString("title","Savi");
          String queuedArtist=call.getString("artist","Savi");
          String queuedEpisode=call.getString("episodeId","");
          String queuedArtwork=call.getString("artworkUrl","");
          Double queuedDuration=call.getDouble("durationMs",0d);
          org.json.JSONArray queuedStarts=call.getArray("lineStartsMs",new JSArray());
          java.util.ArrayList<Long> queuedClean=new java.util.ArrayList<>();
          for(int n=0;n<Math.min(queuedStarts.length(),10000);n++) {
            double value=queuedStarts.optDouble(n,-1);
            if(Double.isFinite(value)&&value>=0)queuedClean.add((long)value);
          }
          queued=new QueuedTrack(
              playbackUri(raw),queuedTitle,queuedArtist,queuedEpisode,queuedArtwork,
              queuedDuration==null||!Double.isFinite(queuedDuration)||queuedDuration<0?0:queuedDuration.longValue(),
              queuedClean.stream().distinct().sorted().mapToLong(Long::longValue).toArray());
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
          if (player != null && ready) {
            ended = false;
            player.seekTo((long) (Math.max(0, call.getDouble("position", 0d)) * 1000));
          }
          break;
        case "rate":
          speed = call.getDouble("value", 1d).floatValue();
          if (player != null) player.setPlaybackSpeed(speed);
          break;
        case "boundary":
          endMs = call.getDouble("endMs", -1d).longValue();
          break;
        case "sleep":
          // JSON epoch milliseconds arrive as Long. Capacitor getDouble only
          // accepts Integer/Float/Double and silently returns its fallback.
          sleepDeadline = PlaybackDeadline.read(call.getData().opt("deadline"));
          break;
        case "stop":
          releasePlayer();
          stopForeground(STOP_FOREGROUND_REMOVE);
          stopSelf();
          break;
      }
      call.resolve();
    } catch (Exception e) {
      call.reject("Playback action failed");
    }
  }

  private JSObject snapshot(String error) {
    JSObject data = new JSObject();
    long engineDuration=player != null && ready ? player.getDuration() : C.TIME_UNSET;
    data.put("id", id);
    data.put("position", player != null && ready ? player.getCurrentPosition() / 1000d : 0);
    data.put("duration", PlaybackDuration.milliseconds(engineDuration, catalogDurationMs) / 1000d);
    data.put("playing", player != null && ready && player.isPlaying());
    data.put("ended", ended);
    data.put("ready", ready);
    data.put("episodeId", episodeId);
    if (error != null) data.put("error", error);
    return data;
  }

  void status(PluginCall call) {
    call.resolve(snapshot(null));
  }

  private void publish(String error) {
    JSObject data = snapshot(error);
    if (events != null) events.accept(data);
    boolean playing=player!=null&&ready&&player.isPlaying();
    if(playing!=notifiedPlaying){notifiedPlaying=playing;updateNotification();}
    if (session != null) {
      session.setPlaybackState(
          new PlaybackState.Builder()
              .setActions(
                  PlaybackState.ACTION_PLAY
                      | PlaybackState.ACTION_PAUSE
                      | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SEEK_TO
                      | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                      | PlaybackState.ACTION_FAST_FORWARD | PlaybackState.ACTION_REWIND)
              .setState(
                  player != null && ready && player.isPlaying()
                      ? PlaybackState.STATE_PLAYING
                      : PlaybackState.STATE_PAUSED,
                  player != null && ready ? player.getCurrentPosition() : 0,
                  speed)
              .build());
    }
  }

  private void releasePlayer() {
    saveCheckpoint(true);
    ready = false;
    sleepDeadline = -1;
    if (player != null) {
      ExoPlayer old = player;
      player = null;
      old.release();
    }
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    if(intent!=null) {
      String action=intent.getAction();
      if("pause".equals(action))pause();else if("play".equals(action))play();
      else if("next".equals(action))navigate(true);else if("previous".equals(action))navigate(false);
    }
    return START_NOT_STICKY;
  }

  @Override
  public void onDestroy() {
    unregisterReceiver(noisy);
    timer.removeCallbacks(tick);
    releasePlayer();
    if (session != null) session.release();
    getSystemService(AudioManager.class).abandonAudioFocusRequest(focus);
    instance = null;
    super.onDestroy();
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }
}
