package com.savilanguages.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.TimeZone;
import org.json.*;

/** Device-private outbox: no audio, subtitles, credentials or network access.
 * Only sealed immutable UUID sessions leave this journal. The mutable crash
 * checkpoint is never exposed, so a retry cannot overwrite a posted session.
 * All methods run on the service/main looper. */
final class ListeningJournal {
  static final String PREFERENCES="savi-listening-journal";
  private final SharedPreferences prefs;
  private JSONArray rows;
  private String owner="",episode="",lang="";
  private int zone;
  private long savedAt=-1;
  final ListeningClock clock=new ListeningClock(this::append);
  ListeningJournal(Context context) {
    prefs=context.getSharedPreferences(PREFERENCES,Context.MODE_PRIVATE);
    try { rows=new JSONArray(prefs.getString("sealed","[]")); }
    catch(JSONException invalid) { rows=new JSONArray(); }
    try {
      JSONObject pending=new JSONObject(prefs.getString("open","{}"));
      if(pending.optLong("engagedMs")>=5000) addUnique(pending);
    } catch(JSONException invalid) { /* An incomplete checkpoint earns no credit. */ }
    persist(null,true);
  }
  void identity(String owner,String episode,String lang) {
    lang=lang==null||lang.length()>32?"":lang;
    if(this.owner.equals(owner)&&this.episode.equals(episode)&&this.lang.equals(lang)) return;
    finish(); this.owner=owner;this.episode=episode;this.lang=lang;
    zone=TimeZone.getDefault().getOffset(System.currentTimeMillis())/60_000;
  }
  void sample(long now,long wall,long position,boolean playing,float speed) {
    if(owner.isEmpty()||episode.isEmpty()||lang.isEmpty()||"und".equals(lang)) return;
    clock.sample(now,wall,position,playing,speed);
    if(savedAt<0||now-savedAt>=5000) { persist(snapshot(),false);savedAt=now; }
  }
  private JSONObject snapshot() {
    ListeningClock.Block b=clock.snapshot(); return b==null?null:json(b);
  }
  private JSONObject json(ListeningClock.Block b) {
    JSONObject row=new JSONObject();
    try {
      row.put("owner",owner).put("id",b.id).put("lang",lang).put("kind","relisten")
        .put("source","relisten:"+episode).put("engagedMs",b.engagedMs)
        .put("startedAtMs",b.startedAtMs).put("endedAtMs",b.endedAtMs)
        .put("createdAtMs",b.endedAtMs).put("tzOffsetMin",zone).put("glossMode","bare");
    } catch(JSONException impossible) { throw new IllegalStateException(impossible); }
    return row;
  }
  private void append(ListeningClock.Block b) { addUnique(json(b));persist(null,true); }
  private void addUnique(JSONObject row) {
    for(int i=0;i<rows.length();i++)
      if(rows.optJSONObject(i).optString("id").equals(row.optString("id"))) return;
    rows.put(row);
    // Roughly two weeks of nonstop audio, bounded across accounts. Oldest
    // unsynced entries expire at capacity; never reuse their ids for new time.
    while(rows.length()>4096) rows.remove(0);
  }
  private void persist(JSONObject open,boolean durable) {
    SharedPreferences.Editor edit=prefs.edit().putString("sealed",rows.toString());
    if(open==null) edit.remove("open"); else edit.putString("open",open.toString());
    if(durable) edit.commit(); else edit.apply();
  }
  void finish() { clock.finish();persist(null,true);savedAt=-1; }
  JSONArray read(String wantedOwner) {
    JSONArray found=new JSONArray();
    for(int i=0;i<rows.length();i++) {
      JSONObject row=rows.optJSONObject(i);
      if(row!=null&&wantedOwner.equals(row.optString("owner"))) found.put(row);
      if(found.length()==100) break;
    }
    return found;
  }
  void acknowledge(String wantedOwner,JSONArray ids) {
    java.util.Set<String> acknowledged=new java.util.HashSet<>();
    for(int i=0;i<Math.min(ids.length(),100);i++) acknowledged.add(ids.optString(i));
    for(int i=rows.length()-1;i>=0;i--) {
      JSONObject row=rows.optJSONObject(i);
      if(wantedOwner.equals(row.optString("owner"))&&acknowledged.contains(row.optString("id"))) rows.remove(i);
    }
    persist(snapshot(),true);
  }
}
