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
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import com.getcapacitor.*;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

@androidx.annotation.OptIn(markerClass = UnstableApi.class)
abstract class PlaybackServiceSystem extends MediaBrowserService {
  public String id = "";
  ExoPlayer player;
  MediaSession session;
  boolean ready = false, ended = false;
  volatile long endMs = -1;
  long sleepDeadline = -1;
  long lastCheckpointAt = -1;
  float speed = 1;
  String owner="";
  String lang="";
  static ListeningJournal listeningJournal;
  static HeardJournal heardJournal;
  boolean heardUnavailable=false;
  static HeardJournal heard(Context context) {
    if(heardJournal==null)heardJournal=new HeardJournal(context.getApplicationContext());
    return heardJournal;
  }
  void sampleHeard() {
    if(heardUnavailable)return; // Local journal; JS gates uploads on receipt support.
    try {
      HeardJournal journal=heard(this);journal.bind(owner,episodeId,lang);
      if(player!=null&&ready)journal.sample(SystemClock.elapsedRealtime(),System.currentTimeMillis(),player.getCurrentPosition(),player.isPlaying(),speed);
    } catch(RuntimeException unavailable) {
      heardUnavailable=true;if(heardJournal!=null)heardJournal.suspend();
      android.util.Log.w("SaviHeard","storage_unavailable"); // Code only, no transcript/identity.
    }
  }
  void heardFailed() {
    heardUnavailable=true;if(heardJournal!=null)heardJournal.suspend();
    android.util.Log.w("SaviHeard","storage_or_cues_unavailable");
  }
  boolean stageHeard(String owner,String episode,String lang,org.json.JSONArray cues) {
    try {heard(this).stage(owner,episode,lang,cues);heardUnavailable=false;return true;}
    catch(Exception unavailable){heardFailed();return false;}
  }
  static void stageSuccessorHeard(Context context, String owner, String episodeId,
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
  void finishHeard() {if(heardJournal!=null)try{heardJournal.finish();}catch(RuntimeException unavailable){heardFailed();}}
  static ListeningJournal listening(Context context) {
    if(listeningJournal==null) listeningJournal=new ListeningJournal(context);
    return listeningJournal;
  }
  void sampleListening() {
    sampleHeard();
    ListeningJournal journal=listening(this);
    journal.identity(owner,episodeId,lang);
    if(player!=null && ready)
      journal.sample(SystemClock.elapsedRealtime(),System.currentTimeMillis(),
          player.getCurrentPosition(),player.isPlaying(),speed);
  }
  String title="Soak";
  String artist="Soak";
  /** The library route to restore when the learner taps Android's Now Playing
   * notification. This is deliberately the episode id, not the random native
   * player id that changes every time a source is loaded. */
  String episodeId="";
  /** Show artwork for Now Playing, or "" when the library resolved none.
   *  Decoration only: the lock screen simply draws no art without it. */
  String artworkUri="";
  /** SystemUI does not fetch remote art URIs — it draws METADATA_KEY_ALBUM_ART,
   *  a Bitmap — so the URI above is resolved once per episode off the main
   *  thread. `artUri` records which URI `art` belongs to, so a stale fetch
   *  landing after the user opened another episode is discarded. */
  Bitmap art;
  Bitmap coastCover;

  Bitmap currentCover() {
    if (art != null && artUri.equals(artworkUri)) return art;
    return episodeId.isEmpty() ? null : coastCover;
  }

  void loadCoastCover() {
    ARTWORK.execute(() -> {
      Bitmap image = BitmapFactory.decodeResource(
          getResources(), R.drawable.coast_harbor);
      if (image == null) return;
      timer.post(() -> {
        if (PlaybackService.instance != this) return;
        coastCover = image;
        if (session != null && currentCover() == image && ready) {
          metadata();
          updateNotification();
        }
      });
    });
  }

  String artUri="";
  static final java.util.concurrent.ExecutorService ARTWORK =
      java.util.concurrent.Executors.newSingleThreadExecutor();
  /** The duration the library already knows for this episode. Our fragmented
   *  MP4 captures carry no mehd box, so ExoPlayer never resolves one itself. */
  long catalogDurationMs=0;
  long[] lineStarts=new long[0];
  /** One fully materialized successor lets Media3 cross an episode boundary
   *  even while Android has frozen the WebView behind the lock screen. */
  PlaybackResume queued;
  boolean awaitingSuccessor;
  boolean notifiedPlaying=false;
  final Handler timer = new Handler(Looper.getMainLooper());
  AudioFocusRequest focus;
  android.net.Uri currentUri;
  boolean restoredFromSystem = false, foreground = false;
  Long adoptedResumePositionMs;
  long idleSince = -1;

  SharedPreferences resumePreferences() {
    return getSharedPreferences(PlaybackResume.PREFERENCES, Context.MODE_PRIVATE);
  }

  PlaybackResume resumable() {
    return resumable(PlaybackResume.TRACK);
  }

  PlaybackResume resumable(String key) {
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

  void saveResume() {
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

  void restoreMetadata(PlaybackResume saved) {
    owner=saved.owner; episodeId=saved.episodeId; id=saved.id;
    title=saved.title; artist=saved.artist; artworkUri=saved.artwork;
    catalogDurationMs=saved.duration; speed=saved.speed; lineStarts=saved.lineStarts;
    lang=saved.lang;
    awaitingSuccessor=saved.hasSuccessor;
    currentUri=android.net.Uri.parse(saved.uri);
    PlaybackResume next=resumable(PlaybackResume.NEXT);
    queued=next != null && id.equals(next.id) && !episodeId.equals(next.episodeId) ? next : null;
  }

  long resumeCursor() {
    return resumeCursor(checkpoints(), owner, episodeId, id);
  }

  static long resumeCursor(SharedPreferences prefs, String owner, String episodeId, String id) {
    String savedSession=prefs.getString(PlaybackResume.SESSION, "");
    if (PlaybackResume.session(owner, episodeId, id).equals(savedSession))
      return prefs.getLong(PlaybackResume.POSITION, 0);
    // Only an automatic transition reuses the bridge ID. Between publishing
    // B and its first checkpoint, ignore any old library bookmark for B.
    if (savedSession.startsWith(PlaybackResume.sessionPrefix(id))) return 0;
    return prefs.getLong(PlaybackCheckpoint.key(owner, episodeId), 0);
  }

  long pausedPosition() {
    long cursor=resumeCursor();
    return cursor < 0 ? checkpoints().getLong(PlaybackResume.END_POSITION, catalogDurationMs) : cursor;
  }

  void ensureForeground() {
    startForeground(4031, notification());
    foreground=true; idleSince=-1;
  }

  boolean foregroundForPlay() {
    try {
      // Android 15+ grants audio focus only to a top app or a foreground
      // service. SystemUI cold Play must promote BEFORE requesting focus.
      if (!foreground) startForegroundService(
          new Intent(this, PlaybackService.class).setAction("resume"));
      ensureForeground(); session.setActive(true);
      if (getSystemService(AudioManager.class).requestAudioFocus(focus)
          == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return true;
      stopForeground(STOP_FOREGROUND_DETACH); foreground=false; stopSelf();
    } catch (IllegalStateException | SecurityException unavailable) {
      publish("Open Savi to resume playback");
    }
    return false;
  }

  final android.content.BroadcastReceiver noisy =
      new android.content.BroadcastReceiver() {
        @Override
        public void onReceive(android.content.Context context, Intent intent) {
          pause();
        }
      };

  SharedPreferences checkpoints() {
    return getSharedPreferences(PlaybackCheckpoint.PREFERENCES, Context.MODE_PRIVATE);
  }

  void saveCheckpoint(boolean force) {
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

  abstract void seek(long position);
  abstract void navigate(boolean next);
  abstract void play();
  abstract void pause();
  abstract void releasePlayer();
  abstract void stopPlayback(boolean dismiss);
  abstract JSObject snapshot(String error);

  void openSystemSession() {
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
    PlaybackResume saved=resumable();
    session = PausedMediaCard.acquire(this, saved);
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
    if (saved != null) {
      restoreMetadata(saved);
      // A retained card knows the decoded duration, even for an untagged file.
      if (session.getController().getMetadata() == null) metadata();
      session.setPlaybackState(new PlaybackState.Builder()
          .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PLAY_FROM_MEDIA_ID)
          .setState(PlaybackState.STATE_PAUSED, pausedPosition(), 0).build());
    }
  }

  Notification notification() {
    boolean playing=player!=null&&ready&&player.isPlaying();
    PendingIntent toggle = playing ? command(0, "pause")
        : PausedMediaCard.playIntent(this);
    PendingIntent open = PendingIntent.getActivity(
        this, 1, openPlayerIntent(),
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
        .setDeleteIntent(PausedMediaCard.deleteIntent(this))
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

  Intent openPlayerIntent() {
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
  void updateNotification(){if (player != null || foreground) getSystemService(NotificationManager.class).notify(4031,notification());}
  PendingIntent command(int request,String action) {
    return PendingIntent.getService(this,request,new Intent(this,PlaybackService.class).setAction(action),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
  }
  /** The lock screen names the show, and falls back to the catalog duration
   *  the library already knows when the engine cannot read one. */
  void metadata() {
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
  void fetchArtwork(final String uri) {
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
        if (PlaybackService.instance != this || !uri.equals(artworkUri)) return;
        art=result;
        metadata();
        updateNotification();
      });
    });
  }

  android.net.Uri playbackUri(String raw) throws Exception {
    return playbackUri(this, raw);
  }

  static android.net.Uri playbackUri(Context context, String raw) throws Exception {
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
  void publish(String error) {
    JSObject data = snapshot(error);
    if (PlaybackService.events != null) PlaybackService.events.accept(data);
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
}
