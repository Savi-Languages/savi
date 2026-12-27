package com.savilanguages.mobile;

import java.util.UUID;
import java.util.function.Consumer;

/** Actual audible relistening, independent of the Activity/WebView lifecycle.
 * No credit for buffering, seeking, or missing native samples. Wall time only
 * labels a block; elapsedRealtime measures it, so clock edits cannot mint time. */
final class ListeningClock {
  static final class Block {
    final String id=UUID.randomUUID().toString();
    final long startedAtMs, monotonicStart;
    long endedAtMs, engagedMs;
    Block(long now, long wall) { monotonicStart=now; startedAtMs=endedAtMs=wall; }
  }
  private final Consumer<Block> closed;
  private Block open;
  private long last=-1, position;
  private boolean wasPlaying;
  private float lastSpeed=1;
  ListeningClock(Consumer<Block> closed) { this.closed=closed; }
  Block snapshot() { return open; }
  void sample(long now,long wall,long media,boolean playing,float speed) {
    long delta=last<0?0:now-last, advance=media-position;
    // ExoPlayer may publish its clock less often than our service polls. Keep
    // the baseline across identical positions, then credit only actual media
    // advancement at the next sample (not the stalled wall interval).
    if(wasPlaying && playing && advance==0 && speed==lastSpeed && delta<=5000) return;
    if(wasPlaying && delta>0 && delta<=5000 && advance>0
        && advance<=delta*lastSpeed+250 && lastSpeed>0) {
      if(open==null) open=new Block(last,wall-delta);
      long credit=Math.min(delta,Math.round(advance/(double)lastSpeed));
      open.engagedMs+=credit;
      open.endedAtMs=open.startedAtMs+Math.max(0,now-open.monotonicStart);
    }
    last=now; position=media; wasPlaying=playing; lastSpeed=speed;
    if(!playing || (open!=null && open.engagedMs>=295_000)) flush();
  }
  void discontinuity() { last=-1; wasPlaying=false; }
  void finish() { flush(); discontinuity(); }
  private void flush() {
    Block block=open; open=null;
    if(block!=null && block.engagedMs>=5000) closed.accept(block);
  }
}
