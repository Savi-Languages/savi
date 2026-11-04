package com.savilanguages.mobile;
import android.net.Uri;
import android.app.ActivityManager;
import android.os.StatFs;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name="SaviTranscription")
public class SaviTranscription extends Plugin {
  private final AtomicBoolean busy=new AtomicBoolean(false);
  private final ExecutorService worker=Executors.newSingleThreadExecutor();
  private File local(String raw) throws Exception {
    Uri uri=Uri.parse(raw);
    if(!"file".equals(uri.getScheme())||uri.getPath()==null)throw new Exception();
    File file=AudioSandbox.resolve(getContext().getApplicationInfo().dataDir,uri.getPath());
    if(!file.isFile())throw new Exception();return file;
  }
  private void capacity(String id,boolean download) {
    ActivityManager manager=getContext().getSystemService(ActivityManager.class);
    ActivityManager.MemoryInfo memory=new ActivityManager.MemoryInfo();manager.getMemoryInfo(memory);
    long disk=new StatFs(getContext().getFilesDir().getPath()).getAvailableBytes();
    TranscriptionModel.requireCapacity(id,memory.availMem,disk,download);
  }
  @PluginMethod public void ensureCapacity(PluginCall call) {
    try {capacity(call.getString("modelId","native-tiny"),call.getBoolean("download",false));call.resolve();}
    catch(Exception error){call.reject(error.getMessage());}
  }
  @PluginMethod public void transcribe(PluginCall call) {
    if(!busy.compareAndSet(false,true)){call.reject("A transcription is already running");return;}
    try {
      File model=local(call.getString("modelUrl","")),audio=local(call.getString("audioUrl",""));
      String lang=call.getString("lang",""),modelId=call.getString("modelId","native-tiny");
      if(!lang.matches("[a-z]{2,3}"))throw new Exception();
      WhisperNative.prepare();
      worker.execute(()->{
        try {capacity(modelId,false);if(!TranscriptionModel.valid(model,modelId))throw new Exception("Speech model verification failed. Download it again.");call.resolve(new JSObject(new String(WhisperNative.run(model.getPath(),audio.getPath(),lang),StandardCharsets.UTF_8)));}
        catch(Exception error){call.reject(error.getMessage());}
        finally {busy.set(false);}
      });
    } catch(Exception error) {busy.set(false);call.reject("Choose valid downloaded audio, model and language");}
  }
  @PluginMethod public void verifyModel(PluginCall call) {
    worker.execute(()->{
      boolean valid=false;
      try {valid=TranscriptionModel.valid(local(call.getString("modelUrl","")),call.getString("modelId","native-tiny"));}catch(Exception ignored){}
      JSObject result=new JSObject();result.put("valid",valid);call.resolve(result);
    });
  }
  @PluginMethod public void cancel(PluginCall call) {WhisperNative.cancel();call.resolve();}
  @Override protected void handleOnPause(){WhisperNative.cancel();}
  @Override protected void handleOnDestroy(){WhisperNative.cancel();worker.shutdown();}
}
