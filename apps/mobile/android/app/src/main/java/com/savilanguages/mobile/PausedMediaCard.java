package com.savilanguages.mobile;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import androidx.core.content.ContextCompat;

/**
 * SystemUI reads the elapsed time through the original notification's token.
 * While the process survives an idle stop, retain just that session, without
 * the service, player, audio focus or a timer. Use only on the main thread.
 */
final class PausedMediaCard extends MediaSession.Callback {
  static final String PLAY = "playFromCard";
  private static final String REMOVED = "com.savilanguages.mobile.CARD_REMOVED";
  private static PausedMediaCard current;

  private final Context app;
  private final MediaSession session;
  private final String identity;
  private final String episode;
  private final BroadcastReceiver removed = new BroadcastReceiver() {
    @Override public void onReceive(Context context, Intent intent) {
      if (current == PausedMediaCard.this) release();
    }
  };

  // Ask for foreground delivery at the first hop. By the time Play is
  // pressed, the system may already have put the process in its empty list.
  private static Intent playCommand(Context context) {
    return new Intent(context, PlaybackService.class).setAction(PLAY);
  }

  static PendingIntent playIntent(Context context) {
    return PendingIntent.getForegroundService(context, 0, playCommand(context),
        PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
  }

  static PendingIntent deleteIntent(Context context) {
    Intent intent = new Intent(REMOVED).setPackage(context.getPackageName());
    return PendingIntent.getBroadcast(context, 0, intent,
        PendingIntent.FLAG_IMMUTABLE);
  }

  static MediaSession acquire(Context context, PlaybackResume saved) {
    if (current != null) {
      if (saved != null && current.identity.equals(identity(saved))) {
        return current.take();
      }
      dismiss(context);
    }
    return new MediaSession(context.getApplicationContext(), "Soak");
  }

  static void dismiss(Context context) {
    if (current != null) current.release();
    context.getSystemService(NotificationManager.class).cancel(4031);
  }

  private static String identity(PlaybackResume saved) {
    return PlaybackResume.session(saved.owner, saved.episodeId, saved.id);
  }

  private static boolean posted(Context context, MediaSession session) {
    NotificationManager manager =
        context.getSystemService(NotificationManager.class);
    for (StatusBarNotification item : manager.getActiveNotifications()) {
      if (item.getId() == 4031 && session.getSessionToken().equals(
          item.getNotification().extras.get(
              Notification.EXTRA_MEDIA_SESSION))) {
        return true;
      }
    }
    return false;
  }

  static void retire(PlaybackService service) {
    MediaSession session = service.session;
    if (session == null) return;
    PlaybackResume saved = service.resumable();
    if (service.foreground || !session.isActive() || saved == null
        || !saved.owner.equals(service.owner) || !saved.id.equals(service.id)
        || !saved.episodeId.equals(service.episodeId)
        || !posted(service, session)) {
      session.release();
      return;
    }
    current = new PausedMediaCard(service.getApplicationContext(), session,
        saved, service.pausedPosition());
  }

  private PausedMediaCard(Context context, MediaSession session,
      PlaybackResume saved, long position) {
    app = context;
    this.session = session;
    identity = identity(saved);
    episode = saved.episodeId;
    ContextCompat.registerReceiver(app, removed, new IntentFilter(REMOVED),
        ContextCompat.RECEIVER_NOT_EXPORTED);
    session.setCallback(this);
    session.setPlaybackState(new PlaybackState.Builder()
        .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_PLAY_FROM_MEDIA_ID
            | PlaybackState.ACTION_STOP)
        .setState(PlaybackState.STATE_PAUSED, position, 0)
        .build());
  }

  private MediaSession take() {
    current = null;
    app.unregisterReceiver(removed);
    session.setCallback(null);
    return session;
  }

  private void release() {
    take().release();
  }

  @Override public void onPlay() {
    if (current != this) return;
    try {
      app.startForegroundService(playCommand(app));
    } catch (IllegalStateException | SecurityException denied) {
      android.util.Log.w("SoakPlayback", "System playback restart denied");
    }
  }

  @Override public void onPlayFromMediaId(String id, Bundle extras) {
    if (episode.equals(id)) onPlay();
  }

  @Override public void onStop() {
    if (current != this) return;
    app.getSharedPreferences(PlaybackResume.PREFERENCES, Context.MODE_PRIVATE)
        .edit().remove(PlaybackResume.TRACK)
        .remove(PlaybackResume.NEXT).commit();
    dismiss(app);
  }
}
