package com.savilanguages.mobile;

import android.app.*;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.*;
import android.media.session.*;
import android.os.*;
import android.service.media.MediaBrowserService;
import android.media.browse.MediaBrowser;
import android.content.pm.PackageManager;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.ForwardingRenderer;
import androidx.media3.exoplayer.PlayerMessage;
import androidx.media3.exoplayer.Renderer;
import com.getcapacitor.*;
import java.util.function.Consumer;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

@androidx.annotation.OptIn(markerClass = UnstableApi.class)
public class PlaybackService extends MediaBrowserService {
  public static PlaybackService instance;
  public static Consumer<JSObject> events;
  public String id = "";
  private ExoPlayer player;
  private PlayerMessage boundaryMessage;
  private MediaSession session;
  private boolean ready = false, ended = false;
  private volatile long endMs = -1;
  private long sleepDeadline = -1;
  private long lastCheckpointAt = -1;
  private float speed = 1;
  private String owner="";
  private String lang="";
  private static ListeningJournal listeningJournal;
  private static HeardJournal heardJournal;
  private boolean heardUnavailable=false;
  static HeardJournal heard(Context context) {
    if(heardJournal==null)heardJournal=new HeardJournal(context.getApplicationContext());
    return heardJournal;
  }
  private void sampleHeard() {
    if(heardUnavailable)return; // Local journal; JS gates uploads on receipt support.
    try {
      HeardJournal journal=heard(this);journal.bind(owner,episodeId,lang);
      if(player!=null&&ready)journal.sample(SystemClock.elapsedRealtime(),System.currentTimeMillis(),player.getCurrentPosition(),player.isPlaying(),speed);
    } catch(RuntimeException unavailable) {
      heardUnavailable=true;if(heardJournal!=null)heardJournal.suspend();
      android.util.Log.w("SaviHeard","storage_unavailable"); // Code only, no transcript/identity.
    }
  }
  private void heardFailed() {
    heardUnavailable=true;if(heardJournal!=null)heardJournal.suspend();
    android.util.Log.w("SaviHeard","storage_or_cues_unavailable");
  }
  private boolean stageHeard(String owner,String episode,String lang,org.json.JSONArray cues) {
    try {heard(this).stage(owner,episode,lang,cues);heardUnavailable=false;return true;}
    catch(Exception unavailable){heardFailed();return false;}
  }
  private static void stageSuccessorHeard(Context context, String owner, String episodeId,
      String nextEpisode,String nextLang,org.json.JSONArray cues) {
    if(nextEpisode.equals(episodeId))return;
    try {heard(context).stage(owner,nextEpisode,nextLang,cues);}
    catch(Exception unavailable) {
      // Failure of B must not suspend A's current clock.
      try {heard(context).forgetCues(owner,nextEpisode);}catch(RuntimeException ignored) {
        // The journal is unavailable. Playback can continue without cues.
      }
      android.util.Log.w("SaviHeard","successor_cues_unavailable");
    }
  }
  private void finishHeard() {if(heardJournal!=null)try{heardJournal.finish();}catch(RuntimeException unavailable){heardFailed();}}
  static ListeningJournal listening(Context context) {
    if(listeningJournal==null) listeningJournal=new ListeningJournal(context);
    return listeningJournal;
  }
  private void sampleListening() {
    sampleHeard();
    ListeningJournal journal=listening(this);
    journal.identity(owner,episodeId,lang);
    if(player!=null && ready)
      journal.sample(SystemClock.elapsedRealtime(),System.currentTimeMillis(),
          player.getCurrentPosition(),player.isPlaying(),speed);
  }
  private String title="Soak";
  private String artist="Soak";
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
  private Bitmap coastCover;

  private Bitmap currentCover() {
    if (art != null && artUri.equals(artworkUri)) return art;
    return episodeId.isEmpty() ? null : coastCover;
  }

  private void loadCoastCover() {
    ARTWORK.execute(() -> {
      Bitmap image = BitmapFactory.decodeResource(
          getResources(), R.drawable.coast_harbor);
      if (image == null) return;
      timer.post(() -> {
        if (instance != this) return;
        coastCover = image;
        if (session != null && currentCover() == image && ready) {
          metadata();
          updateNotification();
        }
      });
    });
  }

  private String artUri="";
  private static final java.util.concurrent.ExecutorService ARTWORK =
      java.util.concurrent.Executors.newSingleThreadExecutor();
  /** The duration the library already knows for this episode. Our fragmented
   *  MP4 captures carry no mehd box, so ExoPlayer never resolves one itself. */
  private long catalogDurationMs=0;
  private long[] lineStarts=new long[0];
  /** One fully materialized successor lets Media3 cross an episode boundary
   *  even while Android has frozen the WebView behind the lock screen. */
  private PlaybackResume queued;
  private boolean advancingQueued=false;
  private boolean awaitingSuccessor;
  // Only an explicit Play after retirement can arm this. Never persist it.
  private boolean waitingForFile;
  private boolean notifiedPlaying=false;
  private final Handler timer = new Handler(Looper.getMainLooper());
  private AudioFocusRequest focus;
  private android.net.Uri currentUri;
  private boolean restoredFromSystem = false, foreground = false;
  private Long adoptedResumePositionMs;
  private long idleSince = -1;
  private static final long IDLE_TIMEOUT_MS = 10 * 60 * 1000;

  private SharedPreferences resumePreferences() {
    return getSharedPreferences(PlaybackResume.PREFERENCES, Context.MODE_PRIVATE);
  }

  /** Called on actual account changes, not Activity teardown or backgrounding. */
  static void selectOwner(Context context, String selected) {
    SharedPreferences prefs=context.getSharedPreferences(PlaybackResume.PREFERENCES, Context.MODE_PRIVATE);
    if (selected.equals(prefs.getString(PlaybackResume.OWNER, ""))) return;
    PlaybackService active=instance;
    if (active != null) active.stopPlayback(false, false);
    prefs.edit().putString(PlaybackResume.OWNER, selected)
        .remove(PlaybackResume.TRACK).remove(PlaybackResume.NEXT).commit();
    if (active != null) active.notifyChildrenChanged(PlaybackResume.ROOT);
  }

  private PlaybackResume resumable() {
    return resumable(PlaybackResume.TRACK);
  }

  private PlaybackResume resumable(String key) {
    SharedPreferences prefs=resumePreferences();
    PlaybackResume saved=PlaybackResume.decode(prefs.getString(key, null),
        prefs.getString(PlaybackResume.OWNER, ""));
    if (saved == null) return null;
    try {
      android.net.Uri uri=playbackUri(saved.uri);
      if ("file".equals(uri.getScheme()) && !new java.io.File(uri.getPath()).isFile()) return null;
      return saved;
    } catch (Exception unavailable) { return null; }
  }

  private void saveResume() {
    if (currentUri == null || !owner.equals(resumePreferences().getString(PlaybackResume.OWNER, ""))) return;
    PlaybackResume saved=new PlaybackResume(owner, episodeId, id, currentUri.toString(), title,
        artist, artworkUri, catalogDurationMs, speed, lineStarts);
    saved.lang=lang;
    saved.hasSuccessor=awaitingSuccessor;
    if (!saved.valid()) return; // Dictionary/preview clips must never replace the episode.
    SharedPreferences.Editor edit=resumePreferences().edit()
        .putString(PlaybackResume.TRACK, saved.encode()).remove(PlaybackResume.NEXT);
    if (queued != null && queued.valid()) edit.putString(PlaybackResume.NEXT, queued.encode());
    edit.commit();
    notifyChildrenChanged(PlaybackResume.ROOT);
  }

  private void restoreMetadata(PlaybackResume saved) {
    owner=saved.owner; episodeId=saved.episodeId; id=saved.id;
    title=saved.title; artist=saved.artist; artworkUri=saved.artwork;
    catalogDurationMs=saved.duration; speed=saved.speed; lineStarts=saved.lineStarts;
    lang=saved.lang;
    awaitingSuccessor=saved.hasSuccessor;
    currentUri=android.net.Uri.parse(saved.uri);
    PlaybackResume next=resumable(PlaybackResume.NEXT);
    queued=next != null && id.equals(next.id) && !episodeId.equals(next.episodeId) ? next : null;
  }

  private long resumeCursor() {
    return resumeCursor(checkpoints(), owner, episodeId, id);
  }

  private static long resumeCursor(SharedPreferences prefs, String owner, String episodeId, String id) {
    String savedSession=prefs.getString(PlaybackResume.SESSION, "");
    if (PlaybackResume.session(owner, episodeId, id).equals(savedSession))
      return prefs.getLong(PlaybackResume.POSITION, 0);
    // Only an automatic transition reuses the bridge ID. Between publishing
    // B and its first checkpoint, ignore any old library bookmark for B.
    if (savedSession.startsWith(PlaybackResume.sessionPrefix(id))) return 0;
    return prefs.getLong(PlaybackCheckpoint.key(owner, episodeId), 0);
  }

  static JSObject retiredSnapshot(Context context, PlaybackResume saved) {
    SharedPreferences prefs=context.getSharedPreferences(PlaybackCheckpoint.PREFERENCES, 0);
    long cursor=resumeCursor(prefs, saved.owner, saved.episodeId, saved.id);
    long position=cursor < 0 ? prefs.getLong(PlaybackResume.END_POSITION, saved.duration) : cursor;
    return new JSObject().put("id", saved.id).put("episodeId", saved.episodeId)
        .put("position", position / 1000d).put("duration", saved.duration / 1000d)
        .put("playing", false).put("ready", true).put("ended", cursor == PlaybackResume.COMPLETED);
  }

  private long pausedPosition() {
    long cursor=resumeCursor();
    return cursor < 0 ? checkpoints().getLong(PlaybackResume.END_POSITION, catalogDurationMs) : cursor;
  }

  private void ensureForeground() {
    startForeground(4031, notification());
    foreground=true; idleSince=-1;
  }

  private boolean foregroundForPlay() {
    try {
      // Android 15+ grants audio focus only to a top app or a foreground
      // service. SystemUI cold Play must promote BEFORE requesting focus.
      startForegroundService(new Intent(this, PlaybackService.class).setAction("resume"));
      ensureForeground(); session.setActive(true);
      if (getSystemService(AudioManager.class).requestAudioFocus(focus)
          == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return true;
      stopForeground(STOP_FOREGROUND_DETACH); foreground=false; stopSelf();
    } catch (IllegalStateException | SecurityException unavailable) {
      publish("Open Savi to resume playback");
    }
    return false;
  }

  private void stopPlayback(boolean dismiss) {
    stopPlayback(dismiss, true);
  }

  private void stopPlayback(boolean dismiss, boolean stopService) {
    if (dismiss && PlaybackCheckpoint.validIdentity(owner, episodeId)) {
      resumePreferences().edit().remove(PlaybackResume.TRACK)
          .remove(PlaybackResume.NEXT).commit();
      notifyChildrenChanged(PlaybackResume.ROOT);
    }
    releasePlayer(); currentUri=null; restoredFromSystem=false;
    timer.removeCallbacks(tick); // No idle polling after a transient clip is disposed.
    queued=null; advancingQueued=false;
    session.setActive(false);
    stopForeground(STOP_FOREGROUND_REMOVE); foreground=false;
    getSystemService(NotificationManager.class).cancel(4031);
    // An account switch can immediately load another source. Do not queue a
    // service destruction behind that new load; explicit dismissal still stops.
    if (stopService) stopSelf();
  }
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
    long cursor = Math.max(0, player.getCurrentPosition());
    boolean atEnd = player.getPlaybackState() == Player.STATE_ENDED;
    long position = PlaybackCheckpoint.position(cursor, duration, atEnd);
    long exact = cursor;
    if (atEnd && endMs < 0)
      exact = player.getPlayWhenReady() ? PlaybackResume.COMPLETED : PlaybackResume.PAUSED_AT_END;
    // The library deliberately resets positions near the edges. System Play
    // resumes this exact session, including a pause during the final seconds.
    SharedPreferences.Editor edit = checkpoints().edit()
        .putString(PlaybackResume.SESSION, PlaybackResume.session(owner, episodeId, id))
        .putLong(PlaybackResume.POSITION, exact)
        .putLong(PlaybackCheckpoint.key(owner, episodeId), position);
    if (exact < 0) edit.putLong(PlaybackResume.END_POSITION, cursor);
    if (force) edit.commit(); else edit.apply();
    lastCheckpointAt = now;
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
    loadCoastCover();
    androidx.core.content.ContextCompat.registerReceiver(
        this,
        noisy,
        new android.content.IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
        androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED);
    NotificationManager nm = getSystemService(NotificationManager.class);
    nm.createNotificationChannel(
        new NotificationChannel(
            "savi-playback", "Soak playback", NotificationManager.IMPORTANCE_LOW));
    session = new MediaSession(this, "Soak");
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
          @Override public void onPlayFromMediaId(String mediaId, Bundle extras) {
            PlaybackResume saved=resumable();
            if (saved != null && saved.episodeId.equals(mediaId)) {
              if (!owner.equals(saved.owner) || !episodeId.equals(mediaId)) releasePlayer();
              play();
            }
          }
          @Override public void onStop() { stopPlayback(true); }
        });
    setSessionToken(session.getSessionToken());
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
    // SystemUI binds at boot to browse recents. This must neither autoplay nor
    // start a foreground service (background starts may be prohibited).
    PlaybackResume saved=resumable();
    if (saved != null) {
      restoreMetadata(saved);
      metadata();
      session.setPlaybackState(new PlaybackState.Builder()
          .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PLAY_FROM_MEDIA_ID)
          .setState(PlaybackState.STATE_PAUSED, pausedPosition(), 0).build());
    }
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
        .setSmallIcon(R.drawable.ic_soak_notification);
    Bitmap cover = currentCover();
    if (cover != null) note.setLargeIcon(cover);
    return note
        .setContentIntent(open)
        .setOngoing(player != null && ready && player.isPlaying())
        .addAction(
            new Notification.Action.Builder(playing?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play, playing?"Pause":"Play", toggle)
                .build())
        .addAction(new Notification.Action.Builder(
            android.R.drawable.ic_media_rew, "Back 10 seconds",
            command(4,"rewind")).build())
        .addAction(new Notification.Action.Builder(
            android.R.drawable.ic_media_ff, "Forward 10 seconds",
            command(5,"forward")).build())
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
  private void updateNotification(){if (player != null || foreground) getSystemService(NotificationManager.class).notify(4031,notification());}
  private PendingIntent command(int request,String action) {
    return PendingIntent.getService(this,request,new Intent(this,PlaybackService.class).setAction(action),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
  }
  private void seek(long position) {
    if (player == null && waitingForFile && currentUri != null) {
      // Cold Play was holding at EOF for B. A deliberate seek back into A
      // takes precedence, even if B finishes downloading during preparation.
      waitingForFile=false;
      ended=false;
      prepare(currentUri, Math.max(0, position), true);
      return;
    }
    if(player==null||!ready)return;
    sampleListening(); listening(this).clock.discontinuity();finishHeard();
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
    session.setSessionActivity(PendingIntent.getActivity(this, 1, openPlayerIntent(),
        PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
    long engine=player!=null&&ready?player.getDuration():C.TIME_UNSET;
    long duration=PlaybackDuration.milliseconds(engine,catalogDurationMs);
    MediaMetadata.Builder meta=new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE,title)
      .putString(MediaMetadata.METADATA_KEY_ARTIST,artist)
      .putLong(MediaMetadata.METADATA_KEY_DURATION,Math.max(0,duration));
    if(!artworkUri.isEmpty()) {
      meta.putString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI,artworkUri)
        .putString(MediaMetadata.METADATA_KEY_ART_URI,artworkUri);
      fetchArtwork(artworkUri);
    }
    Bitmap cover = currentCover();
    if (cover != null)
      meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover);
    session.setMetadata(meta.build());
  }
  /** Resolve a poster URL to a Bitmap once, off the main thread. Artwork is
   *  decoration: every failure path leaves `art` null and Now Playing simply
   *  draws none, so nothing here can interrupt playback. */
  private void fetchArtwork(final String uri) {
    if(uri.equals(artUri))return; // Already fetched, or already in flight.
    art = null;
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
        if (instance != this || !uri.equals(artworkUri)) return;
        art=result;
        metadata();
        updateNotification();
      });
    });
  }

  private final Runnable tick =
      new Runnable() {
        public void run() {
          if ((waitingForFile || (player != null && ready)) &&
              sleepDeadline >= 0 && System.currentTimeMillis() >= sleepDeadline) {
            sleepDeadline = -1;
            pause();
          }
          if (player != null && ready) {
            sampleListening();
            boolean wasPlaying = player.isPlaying();
            if (endMs >= 0 && wasPlaying && player.getCurrentPosition() >= endMs)
              finishBoundary(player, endMs);
            // Paused positions do not change. Keep the native deadline check,
            // but do not force the WebView/React tree to update 20 times/sec.
            if (wasPlaying) {
              saveCheckpoint(false);
              publish(null);
            }
          }
          if (foreground && (ready || player == null)) {
            if (player != null && player.isPlaying()) idleSince=-1;
            else if (idleSince < 0) idleSince=SystemClock.elapsedRealtime();
            else if (SystemClock.elapsedRealtime()-idleSince >= IDLE_TIMEOUT_MS) {
              saveCheckpoint(true);
              stopForeground(STOP_FOREGROUND_DETACH); foreground=false;
              // Android may reclaim us now; the browser descriptor remains resumable.
              stopSelf();
            }
          }
          timer.postDelayed(this, player != null && player.isPlaying() ? 50 : 1000);
        }
      };

  private android.net.Uri playbackUri(String raw) throws Exception {
    return playbackUri(this, raw);
  }

  private static android.net.Uri playbackUri(Context context, String raw) throws Exception {
    int marker = raw.indexOf("/_capacitor_file_");
    if (marker >= 0 || raw.startsWith("file:")) {
      String path = marker >= 0
          ? android.net.Uri.decode(raw.substring(marker + "/_capacitor_file_".length()))
          : android.net.Uri.parse(raw).getPath();
      return android.net.Uri.fromFile(AudioSandbox.resolve(context.getApplicationInfo().dataDir, path));
    }
    if (context.getPackageName().endsWith(".qa")
        && ("/qa-audio.m4a".equals(android.net.Uri.parse(raw).getPath())
            || "asset:///public/qa-audio.m4a".equals(raw)))
      return android.net.Uri.parse("asset:///public/qa-audio.m4a");
    throw new Exception();
  }

  private ExoPlayer prepare(android.net.Uri uri,long start,boolean autoPlay) {
    timer.removeCallbacks(tick);
    timer.post(tick);
    currentUri=uri;
    final ExoPlayer candidate = createPlayer();
    player = candidate;
    candidate.setWakeMode(C.WAKE_MODE_LOCAL);
    candidate.setAudioAttributes(new androidx.media3.common.AudioAttributes.Builder()
        .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), false);
    candidate.addListener(new Player.Listener() {
      @Override public void onPlaybackStateChanged(int state) {
        if (player != candidate) return;
        if (state == Player.STATE_ENDED && scheduleAdvance(candidate)) return;
        if (state == Player.STATE_READY || state == Player.STATE_ENDED) {
          ready = true;
          metadata();
          if (state == Player.STATE_ENDED) {
            // An expired timer/user pause must never become a JS autoplay
            // signal, even when it races the final decoder callback.
            if (sleepDeadline >= 0 && System.currentTimeMillis() >= sleepDeadline) {
              sleepDeadline=-1;
              candidate.pause();
            }
            ended = endMs >= 0 || candidate.getPlayWhenReady();
            saveCheckpoint(true);
          }
          publish(null);
        }
      }
      @Override public void onIsPlayingChanged(boolean playing) {
        if (player == candidate && ready) {sampleListening();publish(null);}
      }
      @Override public void onPositionDiscontinuity(
          Player.PositionInfo oldPosition, Player.PositionInfo newPosition, int reason) {
        if (player == candidate && ready) {
          listening(PlaybackService.this).clock.discontinuity();
          finishHeard();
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
    setBoundary(endMs);
    candidate.setPlaybackSpeed(speed);
    candidate.prepare();
    if(autoPlay)candidate.play();
    return candidate;
  }

  private boolean canAdvance(ExoPlayer completed) {
    return player == completed && completed != null && queued != null
        && completed.getPlaybackState() == Player.STATE_ENDED
        && completed.getPlayWhenReady() && endMs < 0
        && (sleepDeadline < 0 || System.currentTimeMillis() < sleepDeadline);
  }

  private boolean scheduleAdvance(ExoPlayer completed) {
    if (!canAdvance(completed)) return false;
    if (!advancingQueued) {
      advancingQueued=true;
      timer.post(() -> advanceQueued(completed));
    }
    return true;
  }

  private void advanceQueued(ExoPlayer completed) {
    // Re-check intent on the posted turn: pause, a preview or a sleep deadline
    // may have won after STATE_ENDED was received.
    if(!canAdvance(completed)){advancingQueued=false;return;}
    startSuccessor();
  }

  private void startSuccessor() {
    PlaybackResume next=queued;queued=null;
    long remainingSleepDeadline=sleepDeadline;
    releasePlayer();
    sleepDeadline=remainingSleepDeadline;
    title=next.title;artist=next.artist;episodeId=next.episodeId;
    lang=next.lang;
    artworkUri=next.artwork;art=null;artUri="";
    catalogDurationMs=next.duration;lineStarts=next.lineStarts;
    adoptedResumePositionMs=null;
    ended=false;endMs=-1;advancingQueued=false;
    awaitingSuccessor=false;
    metadata();updateNotification();
    getSystemService(AudioManager.class).requestAudioFocus(focus);
    // Keep the exact completion of A until B is ready to checkpoint.
    lastCheckpointAt=-1;
    prepare(android.net.Uri.parse(next.uri),0,true);
    saveResume();
  }

  private void setBoundary(long position) {
    if (boundaryMessage != null) {
      boundaryMessage.cancel();
      boundaryMessage = null;
    }
    endMs = position;
    final ExoPlayer source = player;
    if (source == null || position < 0) return;
    // Fragmented captures on older devices can report the same UI position
    // for several ticks. Schedule the stop on the player's media timeline.
    boundaryMessage = source.createMessage(
            (type, payload) -> finishBoundary(source, position))
        .setLooper(source.getApplicationLooper())
        .setPosition(position)
        .setDeleteAfterDelivery(false)
        .send();
  }

  private void finishBoundary(ExoPlayer source, long position) {
    if (player != source || endMs != position || ended
        || !source.getPlayWhenReady()) return;
    // Media3 may deliver a message beyond the file at its last sample.
    // Let STATE_ENDED report the preview, keeping the queue suppressed.
    if (source.getDuration() > 0 && position >= source.getDuration()) return;
    source.pause();
    // Leave both the decoder and the visible playhead at the clip end.
    source.seekTo(position);
    // A clip preview ends at its boundary. An episode is paused there.
    ended = episodeId.isEmpty();
    publish(null);
  }

  private ExoPlayer createPlayer() {
    DefaultRenderersFactory defaults = new DefaultRenderersFactory(this);
    return new ExoPlayer.Builder(this, (handler, video, audio, text, metadata) -> {
      Renderer[] renderers = defaults.createRenderers(handler, video, audio, text, metadata);
      for (int i = 0; i < renderers.length; i++) {
        if (renderers[i].getTrackType() != C.TRACK_TYPE_AUDIO) continue;
        renderers[i] = new ForwardingRenderer(renderers[i]) {
          @Override public long getDurationToProgressUs(long pos, long elapsed) {
            long delay = super.getDurationToProgressUs(pos, elapsed);
            // Media3 checks positioned messages when a renderer next wakes.
            // Its audio-only sleep reached 270 ms on the Redmi. Keep normal
            // scheduling for continuous playback and the 10 ms cadence for
            // clips whose endpoint the playback thread must observe.
            return endMs < 0 ? delay : Math.min(delay, DEFAULT_DURATION_TO_PROGRESS_US);
          }
        };
      }
      return renderers;
    }).build();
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

  private void play() {
    if (player == null) {
      PlaybackResume saved=resumable();
      if (saved == null) return;
      try {
        restoreMetadata(saved);
        if (!foregroundForPlay()) return;
        ended=false; endMs=-1; sleepDeadline=-1; restoredFromSystem=true;
        long cursor=resumeCursor();
        if (cursor < 0 && queued != null) {
          startSuccessor();
          return;
        }
        if (cursor < 0 && awaitingSuccessor) {
          // A finished file needs no decoder. The WebView may still be
          // downloading B when SystemUI recreates the service.
          waitingForFile=true;
          publish(null);
          return;
        }
        prepare(playbackUri(saved.uri), Math.max(0, cursor), true);
        metadata();
      } catch (Exception unavailable) {
        stopPlayback(false);
      }
      return;
    }
    if (!foregroundForPlay()) return;
    if (player.getPlaybackState() == Player.STATE_ENDED) {
      if (queued != null && endMs < 0) {
        startSuccessor();
        return;
      }
      // A second Play from SystemUI can arrive while the next file is
      // downloading. Leave a natural episode end intact for scheduleAdvance.
      // Replay and repeat deliberately seek first, as do bounded clips.
      if (awaitingSuccessor && endMs < 0 && !episodeId.isEmpty()) {
        player.play();
        return;
      }
      player.seekTo(0);
    }
    ended = false;
    player.setPlaybackSpeed(speed);
    player.play();
    publish(null);
  }

  public void pauseForSpeech(){pause();}
  private void pause() {
    waitingForFile=false;
    // A seek can buffer while playWhenReady is still true. Pause must also
    // cancel that pending playback when audio focus/headphones are lost.
    if (player != null) player.pause();
    saveCheckpoint(true);
    publish(null);
    // ExoPlayer's playback thread can acknowledge the final clock just after
    // pause() returns. Keep the immediate durable save for process death, then
    // checkpoint the settled clock without touching a replaced/resumed player.
    ExoPlayer paused=player;
    timer.postDelayed(() -> {
      if (paused != null && player == paused && !paused.getPlayWhenReady()) {
        saveCheckpoint(true); publish(null);
      }
    }, 200);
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
          seek((long) (Math.max(0, call.getDouble("position", 0d)) * 1000));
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

  private JSObject snapshot(String error) {
    JSObject data = new JSObject();
    long engineDuration=player != null && ready ? player.getDuration() : C.TIME_UNSET;
    data.put("id", id);
    long position = player != null && ready ? player.getCurrentPosition() : 0;
    if (player == null && PlaybackCheckpoint.validIdentity(owner, episodeId))
      position = pausedPosition();
    data.put("position", position / 1000d);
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
                  Math.round(data.optDouble("position", 0) * 1000),
                  playing ? speed : 0)
              .build());
    }
  }

  private void releasePlayer() {
    waitingForFile=false;
    sampleListening(); listening(this).finish();finishHeard();
    saveCheckpoint(true);
    setBoundary(-1);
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
      if (action == null || "resume".equals(action)) ensureForeground();
      if("pause".equals(action))pause();else if("play".equals(action))play();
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
    if (session != null) session.release();
    getSystemService(AudioManager.class).abandonAudioFocusRequest(focus);
    instance = null;
    super.onDestroy();
  }

  @Override public BrowserRoot onGetRoot(String clientPackage, int clientUid, Bundle hints) {
    // The manifest also restricts this exported service to media-control
    // permission holders. Verify callers before exposing even episode titles.
    if (clientUid != android.os.Process.myUid()
        && getPackageManager().checkSignatures(clientUid, android.os.Process.SYSTEM_UID)
            != PackageManager.SIGNATURE_MATCH) return null;
    Bundle extras=new Bundle(); extras.putBoolean(BrowserRoot.EXTRA_RECENT, true);
    return new BrowserRoot(PlaybackResume.ROOT, extras);
  }

  @Override public void onLoadChildren(String parentId, Result<java.util.List<MediaBrowser.MediaItem>> result) {
    PlaybackResume saved=PlaybackResume.ROOT.equals(parentId) ? resumable() : null;
    if (saved == null) { result.sendResult(java.util.Collections.emptyList()); return; }
    MediaDescription.Builder description=new MediaDescription.Builder().setMediaId(saved.episodeId)
        .setTitle(saved.title).setSubtitle(saved.artist);
    if (!saved.artwork.isEmpty()) description.setIconUri(android.net.Uri.parse(saved.artwork));
    result.sendResult(java.util.Collections.singletonList(new MediaBrowser.MediaItem(
        description.build(), MediaBrowser.MediaItem.FLAG_PLAYABLE)));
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
