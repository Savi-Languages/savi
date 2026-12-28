package com.savilanguages.mobile;

import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SaviPlayback")
public class SaviPlayback extends Plugin {
  private int playRequest;
  @PluginMethod public void heardEvents(PluginCall call) {heardAction(call,false);}
  @PluginMethod public void acknowledgeHeard(PluginCall call) {heardAction(call,true);}
  private void heardAction(PluginCall call,boolean acknowledge) {
    getActivity().runOnUiThread(()->{
      String owner=call.getString("owner","");
      String selected=getContext().getSharedPreferences(PlaybackResume.PREFERENCES,0).getString(PlaybackResume.OWNER,"");
      if(!PlaybackCheckpoint.canRead(selected,owner)){call.reject("Account changed");return;}
      try {
        HeardJournal journal=PlaybackService.heard(getContext());
        if(acknowledge){journal.acknowledge(owner,call.getArray("ids",new JSArray()));call.resolve();}
        else call.resolve(new JSObject().put("events",journal.read(owner)));
      } catch(RuntimeException unavailable){call.reject("Listening storage unavailable");}
    });
  }
  @PluginMethod public void listeningEvents(PluginCall call) { listeningAction(call,false); }
  @PluginMethod public void acknowledgeListening(PluginCall call) { listeningAction(call,true); }
  private void listeningAction(PluginCall call,boolean acknowledge) {
    getActivity().runOnUiThread(() -> {
      String owner=call.getString("owner","");
      String selected=getContext().getSharedPreferences(PlaybackResume.PREFERENCES,0)
          .getString(PlaybackResume.OWNER,"");
      if(!PlaybackCheckpoint.canRead(selected,owner)) {call.reject("Account changed");return;}
      ListeningJournal journal=PlaybackService.listening(getContext());
      if(acknowledge) {journal.acknowledge(owner,call.getArray("ids",new JSArray()));call.resolve();}
      else call.resolve(new JSObject().put("sessions",journal.read(owner)));
    });
  }
  @PluginMethod public void selectOwner(PluginCall call) {
    getActivity().runOnUiThread(() -> {
      playRequest++;
      PlaybackService.selectOwner(getContext(), call.getString("owner", ""));
      call.resolve();
    });
  }
  @Override
  public void load() {
    PlaybackService.events = value -> notifyListeners("state", value);
  }

  @PluginMethod
  public void load(PluginCall call) {
    getActivity()
        .runOnUiThread(
            () -> {
              playRequest++;
              PlaybackService service = PlaybackService.instance;
              if (service != null) {
                service.load(call);
                return;
              }
              try {
                getContext().startForegroundService(new Intent(getContext(), PlaybackService.class));
                waitService(call, 0, null);
              } catch (IllegalStateException | SecurityException error) {
                call.reject(
                    "Open Savi before starting playback",
                    "PLAYER_START_NOT_ALLOWED",
                    error);
              }
            });
  }

  private void waitService(PluginCall call, int n, Integer request) {
    PlaybackService service=PlaybackService.instance;
    if (request != null && request != playRequest) {
      call.resolve();
      return;
    }
    if (service != null) {
      if (request == null) service.load(call);
      else if (service.id.equals(call.getString("id"))) service.action("play", call);
      else call.reject("Another recording replaced this player", "PLAYER_REPLACED");
      return;
    }
    if (n > 40) {
      call.reject("Player could not start");
      return;
    }
    new Handler(Looper.getMainLooper()).postDelayed(() -> waitService(call, n + 1, request), 50);
  }

  // The WebView can outlive a paused service. Keep its queue changes scoped
  // to the matching saved session without starting audio or a new service.
  private void updateSavedQueue(PluginCall call, android.content.SharedPreferences prefs,
      PlaybackResume saved) {
    try {
      if (call.getString("url", "").isEmpty()) {
        PlaybackResume next=PlaybackResume.decode(
            prefs.getString(PlaybackResume.NEXT, null), saved.owner);
        String target=call.getString("episodeId", "");
        // The service may have promoted this file just before retirement.
        // Return its clock so the bridge adopts it instead of disposing it.
        if (saved.episodeId.equals(target)) {
          call.resolve(PlaybackService.retiredSnapshot(getContext(), saved));
          return;
        }
        if (next != null && (target.isEmpty() || target.equals(next.episodeId)))
          prefs.edit().remove(PlaybackResume.NEXT).commit();
      } else {
        PlaybackResume next=PlaybackService.readSuccessor(getContext(), call,
            saved.owner, saved.episodeId, saved.id, saved.speed);
        if (!next.valid()) throw new IllegalArgumentException();
        prefs.edit().putString(PlaybackResume.NEXT, next.encode()).commit();
      }
      call.resolve();
    } catch (Exception unavailable) {
      call.reject("Playback action failed");
    }
  }

  private void action(PluginCall call, String action) {
    getActivity()
        .runOnUiThread(
            () -> {
              if ("play".equals(action) || "pause".equals(action) ||
                  "seek".equals(action) || "stop".equals(action)) playRequest++;
              PlaybackService s = PlaybackService.instance;
              if (s != null && s.id.equals(call.getString("id"))) s.action(action, call);
              else if (s == null && ("stop".equals(action) || "queue".equals(action)
                  || "info".equals(action) || "play".equals(action))) {
                android.content.SharedPreferences prefs=getContext().getSharedPreferences(PlaybackResume.PREFERENCES, 0);
                PlaybackResume saved=PlaybackResume.decode(prefs.getString(PlaybackResume.TRACK, null),
                    prefs.getString(PlaybackResume.OWNER, ""));
                if ("play".equals(action)) {
                  // Resume via the same native cursor and staged file as SystemUI.
                  // A normal JS reload would lose the completed episode boundary.
                  if (saved == null || !saved.id.equals(call.getString("id"))) {
                    call.reject("Playback service needs to restart", "PLAYER_UNAVAILABLE");
                    return;
                  }
                  try {
                    getContext().startService(new Intent(getContext(), PlaybackService.class)
                        .setAction("restore"));
                    waitService(call, 0, playRequest);
                  } catch (IllegalStateException | SecurityException unavailable) {
                    call.reject("Playback service needs to restart", "PLAYER_UNAVAILABLE");
                  }
                  return;
                }
                if (saved != null && saved.id.equals(call.getString("id"))) {
                  if ("info".equals(action)) {
                    if (saved.episodeId.equals(call.getString("episodeId"))) {
                      saved.hasSuccessor=call.getBoolean("hasSuccessor", false);
                      prefs.edit().putString(PlaybackResume.TRACK, saved.encode()).commit();
                    }
                    call.resolve();
                    return;
                  }
                  if ("queue".equals(action)) {
                    updateSavedQueue(call, prefs, saved);
                    return;
                  }
                  prefs.edit().remove(PlaybackResume.TRACK)
                      .remove(PlaybackResume.NEXT).commit();
                  getContext().getSystemService(android.app.NotificationManager.class).cancel(4031);
                }
                call.resolve();
              }
              else if (s == null && "seek".equals(action))
                call.reject("Playback service needs to restart", "PLAYER_UNAVAILABLE");
              else if ("play".equals(action))
                call.reject("Another recording replaced this player", "PLAYER_REPLACED");
              else call.resolve();
            });
  }

  @PluginMethod public void info(PluginCall call) {action(call,"info");}
  @PluginMethod public void queue(PluginCall call) {action(call,"queue");}
  @PluginMethod public void checkpoint(PluginCall call) {
    getActivity().runOnUiThread(() -> {
      String owner = call.getString("owner", "");
      String episodeId = call.getString("episodeId", "");
      owner = owner == null ? "" : owner;
      episodeId = episodeId == null ? "" : episodeId;
      PlaybackService service = PlaybackService.instance;
      if (service != null) {
        call.resolve(service.checkpoint(owner, episodeId));
        return;
      }
      android.content.SharedPreferences resume = getContext().getSharedPreferences(
          PlaybackResume.PREFERENCES,
          android.content.Context.MODE_PRIVATE);
      if (!PlaybackCheckpoint.canRead(
          resume.getString(PlaybackResume.OWNER, ""), owner)) {
        JSObject unavailable = new JSObject();
        unavailable.put("found", false);
        unavailable.put("positionMs", 0);
        call.resolve(unavailable);
        return;
      }
      android.content.SharedPreferences saved = getContext().getSharedPreferences(
          PlaybackCheckpoint.PREFERENCES,
          android.content.Context.MODE_PRIVATE);
      String key = PlaybackCheckpoint.key(owner, episodeId);
      JSObject result = new JSObject();
      result.put("found", saved.contains(key));
      result.put("positionMs", saved.getLong(key, 0));
      call.resolve(result);
    });
  }
  @PluginMethod public void status(PluginCall call) {
    getActivity().runOnUiThread(() -> {
      PlaybackService s = PlaybackService.instance;
      if (s != null && s.id.equals(call.getString("id"))) {
        s.status(call);
        return;
      }
      if (s == null) {
        android.content.SharedPreferences prefs=getContext().getSharedPreferences(
            PlaybackResume.PREFERENCES, 0);
        PlaybackResume saved=PlaybackResume.decode(prefs.getString(PlaybackResume.TRACK, null),
            prefs.getString(PlaybackResume.OWNER, ""));
        if (saved != null && saved.id.equals(call.getString("id"))) {
          call.resolve(PlaybackService.retiredSnapshot(getContext(), saved));
          return;
        }
      }
      call.reject("Native playback is not available", "PLAYER_UNAVAILABLE");
    });
  }
  @PluginMethod public void next(PluginCall call) {action(call,"next");}
  @PluginMethod public void previous(PluginCall call) {action(call,"previous");}

  @PluginMethod
  public void play(PluginCall call) {
    action(call, "play");
  }

  @PluginMethod
  public void pause(PluginCall call) {
    action(call, "pause");
  }

  @PluginMethod
  public void seek(PluginCall call) {
    action(call, "seek");
  }

  @PluginMethod
  public void rate(PluginCall call) {
    action(call, "rate");
  }

  @PluginMethod
  public void boundary(PluginCall call) {
    action(call, "boundary");
  }

  @PluginMethod
  public void sleep(PluginCall call) {
    action(call, "sleep");
  }

  @PluginMethod
  public void stop(PluginCall call) {
    action(call, "stop");
  }

  @PluginMethod
  public void stopCurrent(PluginCall call) {
    getActivity().runOnUiThread(() -> {
      playRequest++;
      PlaybackService service = PlaybackService.instance;
      if (service != null) service.action("stop", call);
      else call.resolve();
    });
  }
}
