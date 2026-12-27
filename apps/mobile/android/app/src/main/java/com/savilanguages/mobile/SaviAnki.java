package com.savilanguages.mobile;

import android.database.Cursor;
import android.net.Uri;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Official AnkiDroid provider: query only. No sync, review or note edits. */
@CapacitorPlugin(name="SaviAnki",permissions={@Permission(alias="anki",strings={"com.ichi2.anki.permission.READ_WRITE_DATABASE"})})
public class SaviAnki extends Plugin {
  private static final String BASE="content://com.ichi2.anki.flashcards/";
  private static final int MAX_ITEMS=50000,MAX_BYTES=20000000;
  private final ExecutorService worker=Executors.newSingleThreadExecutor();
  private final AtomicBoolean busy=new AtomicBoolean();
  @PluginMethod public void read(PluginCall call){
    if(!busy.compareAndSet(false,true)){call.reject("An AnkiDroid read is already in progress");return;}
    if(getContext().getPackageManager().resolveContentProvider("com.ichi2.anki.flashcards",0)==null){busy.set(false);call.reject("Install and open AnkiDroid, then retry Refresh Anki evidence.");return;}
    if(getPermissionState("anki")!=PermissionState.GRANTED)requestPermissionForAlias("anki",call,"permissionResult");
    else readCollection(call);
  }
  @PermissionCallback private void permissionResult(PluginCall call){
    if(getPermissionState("anki")!=PermissionState.GRANTED){busy.set(false);call.reject("AnkiDroid access was not granted. Your synced evidence is unchanged.");return;}
    readCollection(call);
  }
  private Cursor query(String path,String[] columns,String selection){
    Cursor cursor=getContext().getContentResolver().query(Uri.parse(BASE+path),columns,selection,null,null);
    if(cursor==null)throw new IllegalStateException("AnkiDroid returned no collection. Open AnkiDroid and retry.");
    try{for(String column:columns)cursor.getColumnIndexOrThrow(column);}
    catch(RuntimeException error){cursor.close();throw error;}
    if(cursor.getCount()>MAX_ITEMS){cursor.close();throw new IllegalStateException("This Anki collection exceeds the mobile limit of 50,000 notes or cards. Refresh from Savi on your computer.");}
    return cursor;
  }
  private static long number(Cursor cursor,String column){
    int index=cursor.getColumnIndexOrThrow(column);
    if(cursor.isNull(index))throw new IllegalStateException("AnkiDroid returned incomplete scheduling data. Update AnkiDroid and retry.");
    return cursor.getLong(index);
  }
  private static String string(Cursor cursor,String column){
    int index=cursor.getColumnIndexOrThrow(column);
    if(cursor.isNull(index))throw new IllegalStateException("AnkiDroid returned incomplete note fields.");
    return cursor.getString(index);
  }
  private void readCollection(PluginCall call){worker.execute(()->{
    try{
      long observedAtMs=System.currentTimeMillis();int bytes=0;
      Map<Long,String[]> models=new HashMap<>();
      try(Cursor c=query("models",new String[]{"_id","field_names"},null)){
        while(c.moveToNext()){
          String fields=string(c,"field_names");bytes+=fields.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
          if(bytes>MAX_BYTES)throw new IllegalStateException("Anki note fields exceed the 20 MB mobile read limit.");
          models.put(number(c,"_id"),fields.split("\u001f",-1));
        }
      }
      Map<Long,JSObject> notes=new LinkedHashMap<>();
      try(Cursor c=query("notes_v2",new String[]{"_id","mid","flds"},null)){
        while(c.moveToNext()){
          String raw=string(c,"flds");bytes+=raw.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
          if(bytes>MAX_BYTES)throw new IllegalStateException("Anki note fields exceed the 20 MB mobile read limit. Refresh from Savi on your computer.");
          String[] names=models.get(number(c,"mid")),values=raw.split("\u001f",-1);
          if(names==null||names.length!=values.length)throw new IllegalStateException("Anki note types changed during the read. Retry when AnkiDroid is idle.");
          JSObject fields=new JSObject();for(int i=0;i<names.length;i++)fields.put(names[i],values[i]);
          JSObject note=new JSObject();note.put("fields",fields);note.put("cards",new JSArray());notes.put(number(c,"_id"),note);
        }
      }
      List<Long> ids=new ArrayList<>();
      try(Cursor c=query("cards",new String[]{"_id"},null)){while(c.moveToNext())ids.add(number(c,"_id"));}
      for(int offset=0;offset<ids.size();offset+=100){
        List<Long> batch=ids.subList(offset,Math.min(ids.size(),offset+100));
        StringJoiner selection=new StringJoiner(",","cid:","");for(long id:batch)selection.add(Long.toString(id));
        Set<Long> seen=new HashSet<>();
        try(Cursor c=query("cards",new String[]{"_id","note_id","interval","reps","queue"},selection.toString())){
          while(c.moveToNext()){
            long id=number(c,"_id");if(!batch.contains(id)||!seen.add(id))throw new IllegalStateException("AnkiDroid returned inconsistent cards. Retry when AnkiDroid is idle.");
            JSObject note=notes.get(number(c,"note_id"));if(note==null)throw new IllegalStateException("Anki notes changed during the read. Retry when AnkiDroid is idle.");
            JSObject card=new JSObject();card.put("intervalDays",number(c,"interval"));card.put("reps",number(c,"reps"));card.put("queue",number(c,"queue"));note.getJSONArray("cards").put(card);
          }
        }
        if(seen.size()!=batch.size())throw new IllegalStateException("Anki cards changed during the read. Retry when AnkiDroid is idle.");
      }
      JSObject result=new JSObject();result.put("observedAtMs",observedAtMs);result.put("notes",new JSArray(new ArrayList<>(notes.values())));call.resolve(result);
    }catch(SecurityException e){call.reject("AnkiDroid access was not granted. Your synced evidence is unchanged.");}
    catch(Exception e){call.reject("Could not read AnkiDroid. Open or update AnkiDroid, then retry. "+(e.getMessage()==null?"":e.getMessage()));}
    finally{busy.set(false);}
  });}
  @Override protected void handleOnDestroy(){worker.shutdown();}
}
