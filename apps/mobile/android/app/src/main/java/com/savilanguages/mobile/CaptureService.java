package com.savilanguages.mobile;

import android.app.*;
import android.content.Intent;
import android.media.*;
import android.media.projection.*;
import android.os.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Explicit, bounded device-playback recording. No microphone source or network I/O. */
public class CaptureService extends Service {
  static volatile CaptureService instance;
  static volatile String pendingOwner, desiredOwner="", failureOwner="", lastFailure="";
  volatile String owner="", error="";
  private volatile CaptureSegments segments;
  volatile long durationMs;
  private final AtomicBoolean stopping=new AtomicBoolean(false);
  private volatile AudioRecord recorder;
  private MediaProjection projection;
  private CaptureStore store;
  private boolean started;
  private Notification.Builder ongoing;
  private long lastProgress;
  private void progress(long elapsed){
    if(stopping.get()||instance!=this||ongoing==null)return;
    CaptureProgress p=new CaptureProgress(elapsed);
    ongoing.setSubText(p.label()).setProgress(
        CaptureProgress.PART_SECONDS,p.seconds,false);
    getSystemService(NotificationManager.class).notify(4032,ongoing.build());
  }
  private final Handler main=new Handler(Looper.getMainLooper());
  private final Runnable deadline=this::stopCapture;
  @Override public void onCreate(){super.onCreate();instance=this;pendingOwner=null;}
  @Override public IBinder onBind(Intent intent){return null;}
  @Override public int onStartCommand(Intent intent,int flags,int startId){
    if(Build.VERSION.SDK_INT<29){stopSelf();return START_NOT_STICKY;}
    if(intent==null){stopSelf();return START_NOT_STICKY;}
    if("stop".equals(intent.getAction())){stopCapture();if(!started)stopSelf();return START_NOT_STICKY;}
    if(started)return START_NOT_STICKY;
    started=true;owner=intent.getStringExtra("owner");
    failureOwner=owner;lastFailure="";
    try {
      NotificationManager nm=getSystemService(NotificationManager.class);
      nm.createNotificationChannel(new NotificationChannel("savi-capture","Device audio recording",NotificationManager.IMPORTANCE_LOW));
      PendingIntent stop=PendingIntent.getService(this,0,new Intent(this,CaptureService.class).setAction("stop"),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
      PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
      ongoing=new Notification.Builder(this,"savi-capture")
        .setSmallIcon(R.drawable.ic_soak_notification)
        .setContentTitle("Recording device audio")
        .setContentText("Audio stays on this device · 10-minute parts · up to 4 hours")
        .setUsesChronometer(true).setOnlyAlertOnce(true)
        .setSubText(new CaptureProgress(0).label())
        .setProgress(CaptureProgress.PART_SECONDS,0,false)
        .setContentIntent(open).setOngoing(true).addAction(new Notification.Action.Builder(null,"Stop recording",stop).build());
      startForeground(4032,ongoing.build(),android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
      // A foreground-service launch must acknowledge its notification even if
      // sign-out raced the already-granted projection result. Stop before any
      // store/projection/audio work when that account is no longer selected.
      if(owner==null || owner.isEmpty() || !owner.equals(desiredOwner)){
        stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();return START_NOT_STICKY;
      }
      store=new CaptureStore(getFilesDir(),owner);
      int partBytes=CaptureStore.MAX_BYTES;
      // Accelerated rollover is available only in the isolated fixture bundle.
      int qaSeconds=intent.getIntExtra("qaPartSeconds",0);
      if(getPackageName().endsWith(".qa")&&qaSeconds>=2&&qaSeconds<=60)partBytes=qaSeconds*16000*2;
      segments=new CaptureSegments(store,partBytes,CaptureSegments.SESSION_BYTES);
      Intent consent=Build.VERSION.SDK_INT>=33?intent.getParcelableExtra("consent",Intent.class):intent.getParcelableExtra("consent");
      projection=getSystemService(MediaProjectionManager.class).getMediaProjection(Activity.RESULT_OK,consent);
      projection.registerCallback(new MediaProjection.Callback(){@Override public void onStop(){stopCapture();}},main);
      AudioPlaybackCaptureConfiguration.Builder capture=new AudioPlaybackCaptureConfiguration.Builder(projection)
        .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN);
      // Only the isolated QA app can record its own original fixture. Product
      // builds always exclude Savi playback to prevent a learning feedback loop.
      if(getPackageName().endsWith(".qa"))capture.addMatchingUid(android.os.Process.myUid());
      else capture.excludeUid(android.os.Process.myUid());
      int buffer=AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
      if(buffer<=0)throw new Exception("This device cannot record supported audio");
      if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED)throw new SecurityException("Audio permission revoked");
      recorder=new AudioRecord.Builder().setAudioFormat(new AudioFormat.Builder().setSampleRate(16000)
        .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build())
        .setBufferSizeInBytes(Math.max(buffer,32000)).setAudioPlaybackCaptureConfig(capture.build()).build();
      if(recorder.getState()!=AudioRecord.STATE_INITIALIZED)throw new Exception("Device audio recording is unavailable");
      recorder.startRecording();
      main.postDelayed(deadline,CaptureSegments.SESSION_MS);
      new Thread(this::record,"savi-device-capture").start();
    }catch(Exception failure){error="Recording could not start. Check audio permission and try again.";finishFailure();}
    return START_NOT_STICKY;
  }
  String activeId(){CaptureSegments current=segments;return current==null?"":current.currentId();}
  private void record(){
    try {
      short[] samples=new short[4096];
      while(!stopping.get()&&!segments.full()){
        int n=recorder.read(samples,0,samples.length,AudioRecord.READ_BLOCKING);
        if(n<0){if(stopping.get())break;throw new Exception("Device audio stopped unexpectedly");}
        if(n>0){
          segments.write(samples,n);
          durationMs=segments.durationMs();
          if(durationMs-lastProgress>=5000){
            long elapsed=durationMs;
            lastProgress=elapsed;
            main.post(()->progress(elapsed));
          }
        }
        else Thread.sleep(10);
      }
    }catch(Exception failure){error="Recording was interrupted. Completed parts are saved. Check available device storage and try again.";}
    finally {
      stopping.set(true);
      durationMs=segments.durationMs();
      try{segments.finish(error);}catch(Exception failure){error="Recording details could not be saved. Check device storage.";}
      main.post(this::release);
    }
  }
  void stopCapture(){stopping.set(true);AudioRecord current=recorder;if(current!=null)try{current.stop();}catch(IllegalStateException ignored){}}
  private void finishFailure(){
    if(segments!=null)try{segments.finish(error);}catch(Exception ignored){}
    release();
  }
  private void release(){
    main.removeCallbacks(deadline);
    failureOwner=owner;lastFailure=error;
    stopCapture();if(recorder!=null){recorder.release();recorder=null;}
    if(projection!=null){projection.stop();projection=null;}
    stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();
  }
  @Override public void onTaskRemoved(Intent root){stopCapture();super.onTaskRemoved(root);}
  @Override public void onDestroy(){main.removeCallbacks(deadline);stopCapture();if(instance==this)instance=null;super.onDestroy();}
}
