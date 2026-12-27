package com.savilanguages.mobile;

import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

@CapacitorPlugin(name = "SaviSpeech")
public class SaviSpeech extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<Runnable> waiting = new ArrayList<>();
    private TextToSpeech tts;
    private boolean ready;
    private boolean initializing;
    private boolean destroyed;
    private long initialization;
    private long generation;
    private PluginCall utterance;
    private String utteranceId;
    private boolean started;

    // All engine and request state belongs to the main thread.
    private void ensure(PluginCall call, Runnable action) {
        if (destroyed) {
            call.reject("Speech engine unavailable");
            return;
        }
        if (ready) {
            action.run();
            return;
        }
        waiting.add(() -> {
            if (ready) action.run();
            else call.reject("Speech engine unavailable");
        });
        if (initializing) return;
        initializing = true;
        long attempt = ++initialization;
        main.postDelayed(() -> finishInit(attempt, false), 15_000);
        try {
            tts = new TextToSpeech(getContext(), status -> main.post(() ->
                finishInit(attempt, status == TextToSpeech.SUCCESS)));
        } catch (RuntimeException unavailable) {
            finishInit(attempt, false);
        }
    }

    private void finishInit(long attempt, boolean success) {
        if (attempt != initialization || !initializing) return;
        initializing = false;
        ready = success && tts != null;
        if (ready) {
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) {
                    main.post(() -> {
                        if (utterance == null || !id.equals(utteranceId)) return;
                        started = true;
                        String request = utterance.getString("requestId");
                        if (request != null) {
                            JSObject data = new JSObject();
                            data.put("requestId", request);
                            notifyListeners("speechStarted", data);
                        }
                    });
                }

                @Override public void onDone(String id) {
                    main.post(() -> finish(id, null));
                }

                @Override public void onError(String id) {
                    main.post(() -> finish(id, "Speech could not play"));
                }

                @Override public void onStop(String id, boolean interrupted) {
                    main.post(() -> finish(id, null));
                }
            });
        } else if (tts != null) {
            tts.shutdown();
            tts = null;
        }
        List<Runnable> tasks = new ArrayList<>(waiting);
        waiting.clear();
        for (Runnable task : tasks) task.run();
    }

    private List<Voice> localVoices() {
        List<Voice> installed = new ArrayList<>();
        Set<Voice> voices = tts.getVoices();
        if (voices == null) return installed;
        for (Voice voice : voices) {
            Set<String> features = voice.getFeatures();
            boolean missing = features != null && features.contains(
                TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED);
            if (!voice.isNetworkConnectionRequired() && !missing) {
                installed.add(voice);
            }
        }
        return installed;
    }

    @PluginMethod public void voices(PluginCall call) {
        main.post(() -> ensure(call, () -> {
            JSArray voices = new JSArray();
            for (Voice voice : localVoices()) {
                JSObject value = new JSObject();
                value.put("lang", voice.getLocale().toLanguageTag());
                value.put("name", voice.getName());
                value.put("localService", true);
                voices.put(value);
            }
            JSObject result = new JSObject();
            result.put("voices", voices);
            call.resolve(result);
        }));
    }

    @PluginMethod public void speak(PluginCall call) {
        main.post(() -> {
            long request = ++generation;
            ensure(call, () -> {
                if (request != generation) {
                    call.resolve();
                    return;
                }
                String text = call.getString("text", "");
                int max = TextToSpeech.getMaxSpeechInputLength();
                if (text.isBlank() || text.length() > max) {
                    call.reject("Speech text is empty or too long");
                    return;
                }
                Locale wanted = Locale.forLanguageTag(call.getString("lang", ""));
                Voice chosen = null;
                for (Voice voice : localVoices()) {
                    Locale locale = voice.getLocale();
                    if (!locale.getLanguage().equals(wanted.getLanguage())) continue;
                    chosen = voice;
                    if (locale.equals(wanted)) break;
                }
                if (chosen == null) {
                    call.reject("No installed voice for this language");
                    return;
                }
                cancel();
                if (tts.setVoice(chosen) != TextToSpeech.SUCCESS) {
                    call.reject("Voice unavailable");
                    return;
                }
                if (PlaybackService.instance != null)
                    PlaybackService.instance.pauseForSpeech();
                utterance = call;
                utteranceId = UUID.randomUUID().toString();
                started = false;
                if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, new Bundle(),
                              utteranceId) == TextToSpeech.ERROR)
                    finish(utteranceId, "Speech could not start");
            });
        });
    }

    private void finish(String id, String error) {
        if (utterance == null || !utteranceId.equals(id)) return;
        PluginCall call = utterance;
        utterance = null;
        utteranceId = null;
        if (error != null) call.reject(error);
        else {
            JSObject result = new JSObject();
            result.put("started", started);
            call.resolve(result);
        }
    }

    private void cancel() {
        if (tts != null) tts.stop();
        if (utterance != null) finish(utteranceId, null);
    }

    @PluginMethod public void stop(PluginCall call) {
        main.post(() -> {
            generation++;
            cancel();
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        main.post(() -> {
            destroyed = true;
            generation++;
            cancel();
            finishInit(initialization, false);
            if (tts != null) tts.shutdown();
            tts = null;
            ready = false;
        });
    }
}
