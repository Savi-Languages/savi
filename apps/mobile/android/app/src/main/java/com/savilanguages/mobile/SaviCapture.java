package com.savilanguages.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.io.File;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

@CapacitorPlugin(name="SaviCapture",permissions={@Permission(alias="audio",strings={Manifest.permission.RECORD_AUDIO}),@Permission(alias="notifications",strings={Manifest.permission.POST_NOTIFICATIONS})})
public class SaviCapture extends Plugin {
  private volatile String selectedOwner="";
  private volatile boolean requesting;
  private final ExecutorService files=Executors.newSingleThreadExecutor();
  @PluginMethod public void selectOwner(PluginCall call){
    selectedOwner=call.getString("owner","");
    CaptureService.desiredOwner=selectedOwner;
    CaptureService active=CaptureService.instance;
    if(active!=null&&!active.owner.equals(selectedOwner))active.stopCapture();
    call.resolve();
  }
  private boolean ownerMatches(PluginCall call){return !selectedOwner.isEmpty()&&selectedOwner.equals(call.getString("owner",""));}
  @PluginMethod public void start(PluginCall call){
    if(Build.VERSION.SDK_INT<29){call.reject("Device audio recording needs Android 10 or later");return;}
    if(!ownerMatches(call)){call.reject("Account changed. Reopen device recording.");return;}
    if(requesting||CaptureService.instance!=null||CaptureService.pendingOwner!=null){call.reject("A recording is already starting or finishing");return;}
    requesting=true;
    if(getPermissionState("audio")!=PermissionState.GRANTED)requestPermissionForAlias("audio",call,"audioPermission");
    else notifications(call);
  }
  @PermissionCallback private void audioPermission(PluginCall call){
    if(getPermissionState("audio")!=PermissionState.GRANTED){requesting=false;call.reject("Audio permission was not granted");return;}
    notifications(call);
  }
  private void notifications(PluginCall call){
    if(Build.VERSION.SDK_INT>=33&&getPermissionState("notifications")==PermissionState.PROMPT)requestPermissionForAlias("notifications",call,"notificationPermission");
    else consent(call);
  }
  @PermissionCallback private void notificationPermission(PluginCall call){consent(call);}
  private void consent(PluginCall call){
    if(!ownerMatches(call)){requesting=false;call.reject("Account changed. Recording cancelled.");return;}
    try{startActivityForResult(call,getContext().getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(),"captureConsent");}
    catch(Exception e){requesting=false;call.reject("Android recording consent could not open");}
  }
  @ActivityCallback private void captureConsent(PluginCall call,ActivityResult result){
    requesting=false;if(call==null)return;
    if(!ownerMatches(call)){call.reject("Account changed. Recording cancelled.");return;}
    if(result.getResultCode()!=Activity.RESULT_OK||result.getData()==null){call.reject("Recording was cancelled");return;}
    try{
      CaptureService.pendingOwner=selectedOwner;
      getContext().startForegroundService(new Intent(getContext(),CaptureService.class).putExtra("owner",selectedOwner).putExtra("consent",result.getData())
        .putExtra("qaPartSeconds",getContext().getPackageName().endsWith(".qa")?call.getInt("qaPartSeconds",0):0));
      call.resolve();
    }catch(Exception e){CaptureService.pendingOwner=null;call.reject("Device recording could not start. Keep Savi open and retry.");}
  }
  @PluginMethod public void stop(PluginCall call){
    CaptureService active=CaptureService.instance;
    if(!ownerMatches(call)){call.reject("Account changed");return;}
    if(active!=null&&selectedOwner.equals(active.owner))active.stopCapture();call.resolve();
  }
  @PluginMethod public void status(PluginCall call){files.execute(()->{
    try{
      if(!ownerMatches(call))throw new Exception("Account changed");
      String owner=call.getString("owner");CaptureService active=CaptureService.instance;
      boolean recording=active!=null&&owner.equals(active.owner);
      String id=recording?active.activeId():null;
      JSObject result=new JSObject();result.put("supported",Build.VERSION.SDK_INT>=29);result.put("recording",recording);result.put("requesting",requesting);
      result.put("durationMs",recording?active.durationMs:0);
      result.put("error",owner.equals(CaptureService.failureOwner)?CaptureService.lastFailure:"");
      JSArray entries=new JSArray();
      for(CaptureStore.Entry e:new CaptureStore(getContext().getFilesDir(),owner).list(id)){
        JSObject item=new JSObject();item.put("id",e.id);item.put("state",e.state);item.put("createdAt",e.createdAt);item.put("durationMs",e.durationMs);item.put("error",e.error);item.put("sessionId",e.sessionId);item.put("partNumber",e.partNumber);entries.put(item);
      }
      result.put("entries",entries);
      if(!ownerMatches(call))throw new Exception("Account changed");call.resolve(result);
    }catch(Exception error){call.reject(error.getMessage());}
  });}
  @PluginMethod public void audio(PluginCall call){files.execute(()->{
    try{
      if(!ownerMatches(call))throw new Exception("Account changed");
      String id=call.getString("id","");CaptureService active=CaptureService.instance;
      if(active!=null&&id.equals(active.activeId()))throw new Exception("Stop recording before reviewing it");
      File audio=new CaptureStore(getContext().getFilesDir(),call.getString("owner")).audio(id);
      if(!audio.isFile()||audio.length()<=44||audio.length()>CaptureStore.MAX_BYTES+44)throw new Exception("This recording has no usable audio");
      JSObject result=new JSObject();result.put("url",android.net.Uri.fromFile(audio).toString());if(!ownerMatches(call))throw new Exception("Account changed");call.resolve(result);
    }catch(Exception error){call.reject(error.getMessage());}
  });}
  @PluginMethod public void remove(PluginCall call){files.execute(()->{
    try{
      if(!ownerMatches(call))throw new Exception("Account changed");CaptureService active=CaptureService.instance;
      new CaptureStore(getContext().getFilesDir(),call.getString("owner")).remove(call.getString("id",""),active==null?null:active.activeId());call.resolve();
    }catch(Exception error){call.reject(error.getMessage());}
  });}
  @Override protected void handleOnDestroy(){files.shutdown();}
}
