package com.savilanguages.mobile;

import android.content.Context;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.sqlite.*;
import org.json.*;
import java.util.UUID;

/** Device-private cue cache and immutable outbox. No credentials/network/audio.
 * SQLite commits each completed cue before it can be exposed to the bridge.
 * Partial in-memory coverage is deliberately not inferred after process death. */
final class HeardJournal extends SQLiteOpenHelper {
  private String owner="",episode="",lang="",encoded="";
  private JSONArray cues=new JSONArray();
  private HeardClock clock;
  HeardJournal(Context context) {this(context,"savi-heard.db");}
  HeardJournal(Context context,String name) {super(context,name,null,1);}
  @Override public void onCreate(SQLiteDatabase db) {
    db.execSQL("CREATE TABLE cues(owner TEXT NOT NULL,episode TEXT NOT NULL,lang TEXT NOT NULL,cues TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(owner,episode))");
    db.execSQL("CREATE TABLE events(id TEXT PRIMARY KEY,owner TEXT NOT NULL,payload TEXT NOT NULL,created INTEGER NOT NULL)");
    db.execSQL("CREATE INDEX heard_owner ON events(owner,created)");
  }
  @Override public void onUpgrade(SQLiteDatabase db,int oldVersion,int newVersion) {throw new IllegalStateException("Unsupported heard journal version");}

  void stage(String owner,String episode,String lang,JSONArray rows) throws JSONException {
    if(owner.isEmpty()||episode.isEmpty())return;
    validate(rows);
    ContentValues values=new ContentValues();values.put("owner",owner);values.put("episode",episode);
    values.put("lang",lang);values.put("cues",rows.toString());values.put("updated",System.currentTimeMillis());
    SQLiteDatabase db=getWritableDatabase();db.beginTransaction();
    try {
      db.delete("cues","owner=? AND episode=?",new String[]{owner,episode});
      db.insertOrThrow("cues",null,values);
      // Current and preloaded successor only. Events retain their own text.
      db.execSQL("DELETE FROM cues WHERE rowid NOT IN (" +
          "SELECT rowid FROM cues ORDER BY CASE WHEN " +
          "(owner=? AND episode=?) OR (owner=? AND episode=?) " +
          "THEN 0 ELSE 1 END, rowid DESC LIMIT 2)",
          new Object[]{this.owner,this.episode,owner,episode});
      db.setTransactionSuccessful();
    } finally {db.endTransaction();}
    if(this.owner.equals(owner)&&this.episode.equals(episode)) install(owner,episode,lang,rows);
  }
  void forgetCues(String owner,String episode) {
    getWritableDatabase().delete("cues","owner=? AND episode=?",new String[]{owner,episode});
  }
  private static void validate(JSONArray rows) throws JSONException {
    if(rows.length()>10000||rows.toString().length()>2_000_000)throw new JSONException("Cue limit");
    long previousEnd=-1;
    for(int i=0;i<rows.length();i++) {
      JSONObject row=rows.getJSONObject(i);long start=row.getLong("startMs"),end=row.getLong("endMs");
      if(start<0||end<=start||start<previousEnd||row.getInt("index")<0
          ||row.optLong("durationMs",end-start)<end-start
          ||row.getString("text").length()>16000)throw new JSONException("Invalid cues");
      previousEnd=end;
    }
  }
  void bind(String owner,String episode,String lang) {
    if(this.owner.equals(owner)&&this.episode.equals(episode)&&this.lang.equals(lang))return;
    JSONArray rows=new JSONArray();
    // A single multilingual cue list can exceed Android's CursorWindow.
    // Fetch the scalar directly instead of filling a cursor row.
    try(SQLiteStatement query=getReadableDatabase().compileStatement(
        "SELECT cues FROM cues WHERE owner=? AND episode=? AND lang=?")) {
      query.bindAllArgsAsStrings(new String[]{owner,episode,lang});
      rows=new JSONArray(query.simpleQueryForString());
    } catch(SQLiteDoneException | JSONException missing) {
      rows=new JSONArray();
    }
    install(owner,episode,lang,rows);
  }
  private void install(String owner,String episode,String lang,JSONArray rows) {
    String next=rows.toString();
    if(this.owner.equals(owner)&&this.episode.equals(episode)&&this.lang.equals(lang)&&encoded.equals(next))return;
    finish();this.owner=owner;this.episode=episode;this.lang=lang;cues=rows;encoded=next;
    long[] starts=new long[rows.length()],ends=new long[rows.length()],durations=new long[rows.length()];
    for(int i=0;i<rows.length();i++){
      JSONObject cue=rows.optJSONObject(i);starts[i]=cue.optLong("startMs");ends[i]=cue.optLong("endMs");
      durations[i]=cue.optLong("durationMs",ends[i]-starts[i]);
    }
    clock=new HeardClock(starts,ends,durations,this::append);
  }
  void sample(long now,long wall,long media,boolean playing,float speed) {
    if(clock!=null&&!owner.isEmpty()&&!lang.isEmpty()&&!"und".equals(lang))clock.sample(now,wall,media,playing,speed);
  }
  boolean tracking(String owner,String episode,String lang) {
    return clock!=null&&!owner.isEmpty()&&!lang.isEmpty()&&!"und".equals(lang)&&cues.length()>0
        &&this.owner.equals(owner)&&this.episode.equals(episode)&&this.lang.equals(lang);
  }
  void discontinuity(){if(clock!=null)clock.discontinuity();}
  void suspend(){clock=null;encoded="";}
  void finish(){if(clock!=null)clock.finish();}
  private void append(int index,long wall) {
    JSONObject cue=cues.optJSONObject(index),row=new JSONObject();String id=UUID.randomUUID().toString();
    try {
      row.put("eventId",id).put("owner",owner).put("lang",lang).put("text",cue.getString("text"))
        .put("source","episode:"+episode+":line:"+cue.getInt("index")).put("occurredAtMs",wall);
    } catch(JSONException invalid){throw new IllegalStateException(invalid);}
    ContentValues values=new ContentValues();values.put("id",id);values.put("owner",owner);
    values.put("payload",row.toString());values.put("created",wall);
    SQLiteDatabase db=getWritableDatabase();db.beginTransaction();
    try {db.insertOrThrow("events",null,values);prune(db,owner);db.setTransactionSuccessful();}
    finally {db.endTransaction();}
  }
  private void prune(SQLiteDatabase db,String owner) {
    long cutoff=System.currentTimeMillis()-30L*86400000L;
    db.delete("cues","updated<?",new String[]{Long.toString(cutoff)});
    // Device-wide bound, including signed-out accounts. Keep newest originals;
    // never retimestamp or re-ID overflow. Actual UTF-8 payload bytes are used.
    db.execSQL("DELETE FROM events WHERE owner=? AND rowid NOT IN (SELECT rowid FROM events WHERE owner=? ORDER BY created DESC,rowid DESC LIMIT 2500)",new Object[]{owner,owner});
    db.execSQL("DELETE FROM events WHERE rowid NOT IN (SELECT rowid FROM events ORDER BY created DESC,rowid DESC LIMIT 5000)");
    // Android's framework SQLite predates window functions on API 24-29.
    long total=android.database.DatabaseUtils.longForQuery(db,"SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) FROM events",null);
    if(total>16777216) {
    long bytes=0,cutRow=-1,cutTime=0;
    try(Cursor c=db.rawQuery("SELECT rowid,created,length(CAST(payload AS BLOB)) FROM events ORDER BY created DESC,rowid DESC",null)) {
      while(c.moveToNext()) {
        bytes+=c.getLong(2);
        if(bytes>16777216){cutRow=c.getLong(0);cutTime=c.getLong(1);break;}
      }
    }
    if(cutRow!=-1)db.delete("events","created<? OR (created=? AND rowid<=?)",
        new String[]{Long.toString(cutTime),Long.toString(cutTime),Long.toString(cutRow)});
    }
  }
  JSONArray read(String owner) {
    prune(getWritableDatabase(),owner);
    JSONArray rows=new JSONArray();
    try(Cursor c=getReadableDatabase().query("events",new String[]{"payload"},"owner=?",new String[]{owner},null,null,"created,rowid","100")) {
      while(c.moveToNext())rows.put(new JSONObject(c.getString(0)));
    }catch(JSONException invalid){throw new IllegalStateException(invalid);}
    return rows;
  }
  void acknowledge(String owner,JSONArray ids) {
    SQLiteDatabase db=getWritableDatabase();db.beginTransaction();
    try {
      for(int i=0;i<Math.min(100,ids.length());i++)db.delete("events","owner=? AND id=?",new String[]{owner,ids.optString(i)});
      db.setTransactionSuccessful();
    }finally{db.endTransaction();}
  }
}
