package com.savilanguages.mobile;

import android.net.Uri;
import androidx.media3.common.*;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.transformer.*;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.Collections;
import java.util.UUID;
import org.json.*;

/** Local-only recap assembly. Inputs and outputs never leave the app sandbox. */
@CapacitorPlugin(name="SaviMedia")
@androidx.annotation.OptIn(markerClass=UnstableApi.class)
public class SaviMedia extends Plugin {
  @PluginMethod public void inspectFile(PluginCall call) {
    new Thread(()->{
      try {
        Uri uri=Uri.parse(call.getString("url",""));
        if(!"file".equals(uri.getScheme()))throw new Exception();
        File file=AudioSandbox.resolve(getContext().getApplicationInfo().dataDir,uri.getPath());
        java.security.MessageDigest digest=java.security.MessageDigest.getInstance("MD5");
        long bytes=0;
        try(java.io.FileInputStream input=new java.io.FileInputStream(file)) {
          byte[] chunk=new byte[65536];int count;
          while((count=input.read(chunk))!=-1){digest.update(chunk,0,count);bytes+=count;}
        }
        StringBuilder hash=new StringBuilder();for(byte b:digest.digest())hash.append(String.format("%02x",b&255));
        JSObject result=new JSObject();result.put("bytes",bytes);result.put("md5",hash.toString());call.resolve(result);
      }catch(Exception error){call.reject("The downloaded file could not be verified");}
    },"savi-file-integrity").start();
  }
  private Transformer exporting;
  private File output;
  @PluginMethod public void buildReel(PluginCall call) {
    getActivity().runOnUiThread(()->{
      if(exporting!=null){call.reject("A recap is already being built");return;}
      try {
        String raw=call.getString("url","");
        int marker=raw.indexOf("/_capacitor_file_");
        if(marker<0 && !raw.startsWith("file:"))throw new Exception();
        String path=marker>=0?Uri.decode(raw.substring(marker+"/_capacitor_file_".length())):Uri.parse(raw).getPath();
        Uri source=Uri.fromFile(AudioSandbox.resolve(getContext().getApplicationInfo().dataDir,path));
        JSArray segments=call.getArray("segments");
        if(segments==null || segments.length()==0 || segments.length()>128)throw new Exception();
        EditedMediaItemSequence.Builder sequence=new EditedMediaItemSequence.Builder(Collections.singleton(C.TRACK_TYPE_AUDIO));
        long total=0; int clips=0;
        for(int i=0;i<segments.length();i++) {
          JSONObject segment=segments.getJSONObject(i);
          if(segment.has("silenceMs")) {
            long ms=segment.getLong("silenceMs");
            if(ms<=0 || ms>10000)throw new Exception();
            sequence.addGap(ms*1000); total+=ms;
          } else {
            long start=segment.getLong("startMs"),end=segment.getLong("endMs");
            if(start<0 || end<=start || end>86400000)throw new Exception();
            MediaItem item=new MediaItem.Builder().setUri(source).setClippingConfiguration(
                new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(start).setEndPositionMs(end).build()).build();
            sequence.addItem(new EditedMediaItem.Builder(item).setRemoveVideo(true).build());
            total+=end-start; clips++;
          }
          if(total>900000)throw new Exception();
        }
        if(clips==0)throw new Exception();
        File dir=new File(getContext().getCacheDir(),"recaps");
        if(!dir.isDirectory() && !dir.mkdirs())throw new Exception();
        output=new File(dir,UUID.randomUUID()+".m4a");
        final File target=output;
        exporting=new Transformer.Builder(getContext()).setAudioMimeType(MimeTypes.AUDIO_AAC)
            .addListener(new Transformer.Listener(){
              @Override public void onCompleted(Composition composition,ExportResult result){
                exporting=null;output=null;
                JSObject data=new JSObject();data.put("url",Uri.fromFile(target).toString());
                data.put("durationMs",result.durationMs);call.resolve(data);
              }
              @Override public void onError(Composition composition,ExportResult result,ExportException error){
                exporting=null;output=null;target.delete();call.reject("Recap audio could not be built");
              }
            }).build();
        exporting.start(new Composition.Builder(sequence.build()).build(),target.getAbsolutePath());
      } catch(Exception error) {
        if(exporting!=null)exporting.cancel(); exporting=null;
        if(output!=null)output.delete(); output=null;
        call.reject("A recap needs valid downloaded audio and clip times");
      }
    });
  }
  @Override protected void handleOnDestroy(){
    if(exporting!=null)exporting.cancel();
    if(output!=null)output.delete();
  }
}
