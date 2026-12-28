package com.savilanguages.mobile;

import java.util.function.BiConsumer;

/** Media overlap, not wall time or restored position. No network/Android state.
 * A cue earns an encounter after at least half actually plays. Flush on pause,
 * cue exit and source replacement. Discontinuities never credit the seek. */
final class HeardClock {
  private final long[] starts,ends,durations,credit;
  private final BiConsumer<Integer,Long> heard;
  private int current=-1;
  private long last=-1,position,wall;
  private boolean wasPlaying;
  private float speed=1;
  HeardClock(long[] starts,long[] ends,BiConsumer<Integer,Long> heard) {
    this(starts,ends,java.util.stream.IntStream.range(0,starts.length).mapToLong(i->ends[i]-starts[i]).toArray(),heard);
  }
  HeardClock(long[] starts,long[] ends,long[] durations,BiConsumer<Integer,Long> heard) {
    this.starts=starts;this.ends=ends;this.durations=durations;this.credit=new long[starts.length];this.heard=heard;
  }
  void sample(long now,long wall,long media,boolean playing,float rate) {
    long delta=last<0?0:now-last,advance=media-position;
    if(wasPlaying&&playing&&advance==0&&rate==speed&&delta<=5000) return;
    if(wasPlaying&&delta>0&&delta<=5000&&advance>0&&speed>0&&advance<=delta*speed+250) {
      // Credit crossed short cues too, but never overlapping subtitle variants.
      for(int i=Math.max(0,containing(position));i<starts.length&&starts[i]<media;i++) {
        long overlap=Math.min(media,ends[i])-Math.max(position,starts[i]);
        if(overlap>0) credit[i]+=overlap;
        if(ends[i]<=media) emit(i,wall);
      }
    }
    int next=containing(media);
    if(next!=current) emit(current,wall);
    current=next;this.wall=wall;last=now;position=media;wasPlaying=playing;speed=rate;
    if(!playing) emit(current,wall);
  }
  private int containing(long media) {
    int low=0,high=starts.length;
    while(low<high) {int mid=(low+high)>>>1;if(starts[mid]<=media)low=mid+1;else high=mid;}
    int index=low-1;
    return index>=0&&media<ends[index]?index:-1;
  }
  private void emit(int index,long wall) {
    if(index>=0&&credit[index]>0&&credit[index]*2>=durations[index]) {
      heard.accept(index,wall);credit[index]=0;
    }
  }
  void discontinuity() {
    emit(current,wall);
    // Replaying one short fragment cannot establish full cue coverage.
    // A pause without a seek keeps the partial credit.
    if(current>=0)credit[current]=0;
    last=-1;wasPlaying=false;current=-1;
  }
  void finish() { discontinuity(); }
}
