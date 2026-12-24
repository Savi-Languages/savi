package com.savilanguages.mobile;
import android.os.*;
import android.speech.tts.*;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.*;

@CapacitorPlugin(name="SaviSpeech")
public class SaviSpeech extends Plugin {
 private TextToSpeech tts;
 private boolean ready=false,initializing=false;
 private final Handler main=new Handler(Looper.getMainLooper());
 private final List<Runnable> waiting=new ArrayList<>();
 private PluginCall utterance;
 private String utteranceId="";
 private long generation=0;
 private void ensure(PluginCall call,Runnable action) {
  getActivity().runOnUiThread(()->{
   if(ready){action.run();return;}
   waiting.add(()->{if(ready)action.run();else call.reject("Speech engine unavailable");});
   if(initializing)return;
   initializing=true;
   tts=new TextToSpeech(getContext(),status->main.post(()->{
    ready=status==TextToSpeech.SUCCESS;
    if(ready)tts.setOnUtteranceProgressListener(new UtteranceProgressListener(){
     public void onStart(String id){}
     public void onDone(String id){finish(id,null);}
     public void onError(String id){finish(id,"Speech could not play");}
    });
    List<Runnable> tasks=new ArrayList<>(waiting);waiting.clear();for(Runnable task:tasks)task.run();
   }));
   main.postDelayed(()->{if(!ready){List<Runnable> tasks=new ArrayList<>(waiting);waiting.clear();for(Runnable task:tasks)task.run();}},15000);
  });
 }
 private List<Voice> localVoices() {
  List<Voice> result=new ArrayList<>();
  if(tts.getVoices()!=null)for(Voice v:tts.getVoices())if(!v.isNetworkConnectionRequired()&&!v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))result.add(v);
  return result;
 }
 @PluginMethod public void voices(PluginCall call) {
  ensure(call,()->{
   JSArray voices=new JSArray();
   for(Voice voice:localVoices()){JSObject v=new JSObject();v.put("lang",voice.getLocale().toLanguageTag());v.put("name",voice.getName());v.put("localService",true);voices.put(v);}
   JSObject result=new JSObject();result.put("voices",voices);call.resolve(result);
  });
 }
 @PluginMethod public void speak(PluginCall call) {
  getActivity().runOnUiThread(()->{
  final long request=++generation;
  ensure(call,()->{
   if(request!=generation){call.resolve();return;}
   String text=call.getString("text",""),lang=call.getString("lang","");
   if(text.isBlank()||text.length()>TextToSpeech.getMaxSpeechInputLength()){call.reject("Speech text is empty or too long");return;}
   Locale wanted=Locale.forLanguageTag(lang);Voice chosen=null;
   for(Voice voice:localVoices())if(voice.getLocale().getLanguage().equals(wanted.getLanguage())) {
    chosen=voice;if(voice.getLocale().toLanguageTag().equalsIgnoreCase(lang))break;
   }
   if(chosen==null){call.reject("No installed voice for this language");return;}
   cancel();
   if(PlaybackService.instance!=null)PlaybackService.instance.pauseForSpeech();
   if(tts.setVoice(chosen)!=TextToSpeech.SUCCESS){call.reject("Voice unavailable");return;}
   utterance=call;utteranceId=UUID.randomUUID().toString();
   if(tts.speak(text,TextToSpeech.QUEUE_FLUSH,new Bundle(),utteranceId)==TextToSpeech.ERROR)finish(utteranceId,"Speech could not start");
  });
  });
 }
 private void finish(String id,String error){main.post(()->{if(utterance==null||!utteranceId.equals(id))return;PluginCall call=utterance;utterance=null;if(error==null)call.resolve();else call.reject(error);});}
 private void cancel(){if(tts!=null)tts.stop();if(utterance!=null){utterance.resolve();utterance=null;}utteranceId="";}
 @PluginMethod public void stop(PluginCall call){getActivity().runOnUiThread(()->{generation++;cancel();call.resolve();});}
 @Override protected void handleOnDestroy(){main.post(()->{cancel();if(tts!=null)tts.shutdown();});}
}
