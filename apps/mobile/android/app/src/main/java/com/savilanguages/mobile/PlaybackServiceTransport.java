package com.savilanguages.mobile;

import android.app.*;
import android.media.*;
import android.os.*;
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

@androidx.annotation.OptIn(markerClass = UnstableApi.class)
abstract class PlaybackServiceTransport extends PlaybackServiceSystem {
  private PlayerMessage boundaryMessage;
  long mixStartMs = -1;
  int mixSeek = 0;
  boolean advancingQueued=false;
  // Only an explicit Play after retirement can arm this. Never persist it.
  boolean waitingForFile;
  private static final long IDLE_TIMEOUT_MS = 10 * 60 * 1000;

  void stopPlayback(boolean dismiss) {
    stopPlayback(dismiss, true);
  }

  void stopPlayback(boolean dismiss, boolean stopService) {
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

  void seek(long position) {
    seek(position, true);
  }

  void seek(long position, boolean fromSystem) {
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
    if (fromSystem && mixStartMs >= 0) mixSeek++;
    player.seekTo(PlaybackSeek.target(
        position, player.getDuration(), mixStartMs, endMs));
  }
  void navigate(boolean next) {
    if(player==null||!ready)return;
    long target=next?LineNavigation.next(lineStarts,player.getCurrentPosition()):LineNavigation.previous(lineStarts,player.getCurrentPosition());
    if(target>=0)seek(target);
  }

  final Runnable tick =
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

  ExoPlayer prepare(android.net.Uri uri,long start,boolean autoPlay) {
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
          listening(PlaybackServiceTransport.this).clock.discontinuity();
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

  boolean canAdvance(ExoPlayer completed) {
    return player == completed && completed != null && queued != null
        && completed.getPlaybackState() == Player.STATE_ENDED
        && completed.getPlayWhenReady() && endMs < 0
        && (sleepDeadline < 0 || System.currentTimeMillis() < sleepDeadline);
  }

  boolean scheduleAdvance(ExoPlayer completed) {
    if (!canAdvance(completed)) return false;
    if (!advancingQueued) {
      advancingQueued=true;
      timer.post(() -> advanceQueued(completed));
    }
    return true;
  }

  void advanceQueued(ExoPlayer completed) {
    // Re-check intent on the posted turn: pause, a preview or a sleep deadline
    // may have won after STATE_ENDED was received.
    if(!canAdvance(completed)){advancingQueued=false;return;}
    startSuccessor();
  }

  void startSuccessor() {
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

  void setBoundary(long position) {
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

  void finishBoundary(ExoPlayer source, long position) {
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

  ExoPlayer createPlayer() {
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

  void play() {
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
    // System Play may arrive while the WebView is loading the next clip.
    // Never replay from file zero or start past this clip's boundary.
    if (mixStartMs >= 0 && (ended || !ready ||
        player.getPlaybackState() == Player.STATE_ENDED ||
        player.getCurrentPosition() >= endMs)) return;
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
  void pause() {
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

  void releasePlayer() {
    waitingForFile=false;
    sampleListening(); listening(this).finish();finishHeard();
    saveCheckpoint(true);
    setBoundary(-1);
    mixStartMs = -1;
    mixSeek = 0;
    ready = false;
    sleepDeadline = -1;
    if (player != null) {
      ExoPlayer old = player;
      player = null;
      old.release();
    }
  }
}
