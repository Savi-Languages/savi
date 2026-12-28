package com.savilanguages.mobile;

import java.io.StringReader;
import java.io.StringWriter;
import java.util.Properties;
import java.util.Arrays;
import java.util.stream.Collectors;

/** Local-only descriptor. Position lives in the existing account-scoped checkpoint.
 * Never stores credentials, autoplay intent, or an expired sleep timer. */
final class PlaybackResume {
  static final String PREFERENCES = "savi-playback-resume";
  static final String OWNER = "owner", TRACK = "track", ROOT = "recent";
  static final String NEXT = "next";
  static final String SESSION = "session", POSITION = "cursor";
  static final String END_POSITION = "endPosition";
  static final long COMPLETED = -1, PAUSED_AT_END = -2;
  final String owner, episodeId, id, uri, title, artist, artwork;
  final long duration;
  final float speed;
  final long[] lineStarts;
  String lang="";
  boolean hasSuccessor;

  // A playlist keeps the bridge id across transitions, so an exact resume
  // point must match both the session and its account-scoped episode.
  static String session(String owner, String episode, String id) {
    return sessionPrefix(id) + PlaybackCheckpoint.key(owner, episode);
  }

  static String sessionPrefix(String id) {
    return id.length() + ":" + id;
  }

  PlaybackResume(String owner, String episodeId, String id, String uri, String title,
      String artist, String artwork, long duration, float speed, long[] lineStarts) {
    this.owner=owner; this.episodeId=episodeId; this.id=id; this.uri=uri;
    this.title=title; this.artist=artist; this.artwork=artwork;
    this.duration=duration; this.speed=speed; this.lineStarts=lineStarts.clone();
  }

  boolean valid() {
    return PlaybackCheckpoint.validIdentity(owner, episodeId) && !id.isEmpty()
        && !title.isEmpty() && (uri.startsWith("file:") || uri.equals("asset:///public/qa-audio.m4a"))
        && duration >= 0 && Float.isFinite(speed) && speed > 0 && speed <= 4
        && lineStarts.length <= 10_000 && Arrays.stream(lineStarts).allMatch(n -> n >= 0);
  }

  String encode() {
    Properties p = new Properties();
    p.setProperty("version", "1"); p.setProperty("owner", owner);
    p.setProperty("lang",lang);
    if (hasSuccessor) p.setProperty("hasSuccessor", "true");
    p.setProperty("episode", episodeId); p.setProperty("id", id); p.setProperty("uri", uri);
    p.setProperty("title", title); p.setProperty("artist", artist); p.setProperty("artwork", artwork);
    p.setProperty("duration", Long.toString(duration)); p.setProperty("speed", Float.toString(speed));
    p.setProperty("lines", Arrays.stream(lineStarts).mapToObj(Long::toString).collect(Collectors.joining(",")));
    try { StringWriter out=new StringWriter(); p.store(out, null); return out.toString(); }
    catch (java.io.IOException impossible) { throw new IllegalStateException(impossible); }
  }

  static PlaybackResume decode(String value, String selectedOwner) {
    if (value == null || value.length() > 512_000 || selectedOwner == null || selectedOwner.isEmpty()) return null;
    try {
      Properties p=new Properties(); p.load(new StringReader(value));
      if (!"1".equals(p.getProperty("version")) || !selectedOwner.equals(p.getProperty("owner"))) return null;
      String lines=p.getProperty("lines", "");
      PlaybackResume result=new PlaybackResume(selectedOwner, p.getProperty("episode", ""),
          p.getProperty("id", ""), p.getProperty("uri", ""), p.getProperty("title", ""),
          p.getProperty("artist", ""), p.getProperty("artwork", ""),
          Long.parseLong(p.getProperty("duration")), Float.parseFloat(p.getProperty("speed")),
          lines.isEmpty() ? new long[0] : Arrays.stream(lines.split(",")).mapToLong(Long::parseLong).toArray());
      result.lang=p.getProperty("lang", "");
      result.hasSuccessor=Boolean.parseBoolean(p.getProperty("hasSuccessor"));
      return result.valid() ? result : null;
    } catch (Exception invalid) { return null; }
  }
}
