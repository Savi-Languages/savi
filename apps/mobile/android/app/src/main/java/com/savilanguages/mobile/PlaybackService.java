package com.savilanguages.mobile;

import android.app.*;
import android.content.Intent;
import android.media.*;
import android.media.session.*;
import android.os.*;
import com.getcapacitor.*;
import java.io.File;
import java.util.function.Consumer;

public class PlaybackService extends Service {
  public static PlaybackService instance;
  public static Consumer<JSObject> events;
  public String id = "";
  private MediaPlayer player;
  private MediaSession session;
  private boolean ready = false, ended = false;
  private long endMs = -1, sleepDeadline = -1;
  private float speed = 1;
  private final Handler timer = new Handler(Looper.getMainLooper());
  private AudioFocusRequest focus;
  private final android.content.BroadcastReceiver noisy =
      new android.content.BroadcastReceiver() {
        @Override
        public void onReceive(android.content.Context context, Intent intent) {
          pause();
        }
      };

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
    Intent intent = new Intent(this, PlaybackService.class).setAction("pause");
    PendingIntent pause =
        PendingIntent.getService(
            this, 0, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    PendingIntent open =
        PendingIntent.getActivity(
            this,
            1,
            new Intent(this, MainActivity.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    return new Notification.Builder(this, "savi-playback")
        .setContentTitle("Savi")
        .setContentText("Episode playback")
        .setSmallIcon(android.R.drawable.ic_media_play)
        .setContentIntent(open)
        .setOngoing(player != null && ready && player.isPlaying())
        .addAction(
            new Notification.Action.Builder(android.R.drawable.ic_media_pause, "Pause", pause)
                .build())
        .setStyle(
            new Notification.MediaStyle()
                .setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(0))
        .build();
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
              player.pause();
              ended = true;
            }
            // Paused positions do not change. Keep the native deadline check,
            // but do not force the WebView/React tree to update 20 times/sec.
            if (wasPlaying) publish(null);
          }
          timer.postDelayed(this, 50);
        }
      };

  public void load(PluginCall call) {
    try {
      String raw = call.getString("url"), next = call.getString("id");
      if (raw == null || next == null) throw new Exception();
      releasePlayer();
      id = next;
      ended = false;
      endMs = call.getDouble("endMs", -1d).longValue();
      long start = call.getDouble("startMs", 0d).longValue();
      player = new MediaPlayer();
      // MediaPlayer releases this automatically on pause/stop/release. Native
      // sentence and sleep timers must keep running while the screen is off.
      player.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
      player.setAudioAttributes(
          new AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_MEDIA)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build());
      int marker = raw.indexOf("/_capacitor_file_");
      if (marker >= 0 || raw.startsWith("file:")) {
        String path =
            marker >= 0
                ? android.net.Uri.decode(raw.substring(marker + "/_capacitor_file_".length()))
                : android.net.Uri.parse(raw).getPath();
        File file = AudioSandbox.resolve(getApplicationInfo().dataDir, path);
        player.setDataSource(file.getPath());
      } else if (android.net.Uri.parse(raw).getPath().equals("/qa-audio.m4a")) {
        android.content.res.AssetFileDescriptor asset = getAssets().openFd("public/qa-audio.m4a");
        player.setDataSource(asset.getFileDescriptor(), asset.getStartOffset(), asset.getLength());
        asset.close();
      } else throw new Exception();
      player.setOnPreparedListener(
          p -> {
            p.setOnSeekCompleteListener(
                m -> {
                  ready = true;
                  publish(null);
                });
            p.seekTo(start, MediaPlayer.SEEK_CLOSEST);
          });
      player.setOnCompletionListener(
          p -> {
            ended = true;
            publish(null);
          });
      player.setOnErrorListener(
          (p, a, b) -> {
            ready = false;
            publish("Recording could not be decoded");
            releasePlayer();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return true;
          });
      player.prepareAsync();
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
    ended = false;
    player.setPlaybackParams(new PlaybackParams().setSpeed(speed));
    player.start();
    publish(null);
  }

  private void pause() {
    if (player != null && ready && player.isPlaying()) player.pause();
    publish(null);
  }

  public void action(String action, PluginCall call) {
    try {
      switch (action) {
        case "play":
          play();
          break;
        case "pause":
          pause();
          break;
        case "seek":
          if (player != null && ready) {
            ended = false;
            player.seekTo(
                (long) (Math.max(0, call.getDouble("position", 0d)) * 1000),
                MediaPlayer.SEEK_CLOSEST);
          }
          break;
        case "rate":
          speed = call.getDouble("value", 1d).floatValue();
          if (player != null && ready && player.isPlaying())
            player.setPlaybackParams(new PlaybackParams().setSpeed(speed));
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

  private void publish(String error) {
    JSObject data = new JSObject();
    data.put("id", id);
    data.put("position", player != null && ready ? player.getCurrentPosition() / 1000d : 0);
    data.put("duration", player != null && ready ? player.getDuration() / 1000d : 0);
    data.put("playing", player != null && ready && player.isPlaying());
    data.put("ended", ended);
    data.put("ready", ready);
    if (error != null) data.put("error", error);
    if (events != null) events.accept(data);
    if (session != null) {
      session.setPlaybackState(
          new PlaybackState.Builder()
              .setActions(
                  PlaybackState.ACTION_PLAY
                      | PlaybackState.ACTION_PAUSE
                      | PlaybackState.ACTION_PLAY_PAUSE)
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
    ready = false;
    sleepDeadline = -1;
    if (player != null) {
      player.release();
      player = null;
    }
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    if (intent != null && "pause".equals(intent.getAction())) pause();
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
