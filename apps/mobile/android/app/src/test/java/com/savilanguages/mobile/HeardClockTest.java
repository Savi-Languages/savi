package com.savilanguages.mobile;
import static org.junit.Assert.*;
import java.util.*;
import org.junit.Test;

public class HeardClockTest {
  private final List<Integer> heard=new ArrayList<>();
  private final HeardClock clock=new HeardClock(new long[]{0,2000},new long[]{2000,4000},
      (index,wall)->heard.add(index));
  private void play(long start,long end,long now,float speed) {
    for(long p=start;p<=end;p+=100) clock.sample(now+(long)((p-start)/speed),1_000_000+p,p,true,speed);
  }
  @Test public void emitsOnceAfterRealCoverageAndAllowsGenuineReplay() {
    play(0,2000,0,1); clock.finish(); clock.finish();
    assertEquals(Arrays.asList(0),heard);
    play(0,2000,3000,1); clock.finish();
    assertEquals(Arrays.asList(0,0),heard);
  }
  @Test public void repeatedShortSeeksDoNotInventCoverage() {
    for (int i=0;i<3;i++) {
      play(0,400,i*1000,1);
      clock.discontinuity();
    }
    assertTrue(heard.isEmpty());
  }
  @Test public void pauseAndResumePreservesContinuousCoverage() {
    play(0,600,0,1);
    clock.sample(600,1_000_600,600,false,1);
    play(600,1200,2000,1);
    clock.finish();
    assertEquals(Arrays.asList(0),heard);
  }
  @Test public void seekAndStallDoNotCountUnheardWords() {
    play(0,400,0,1); clock.discontinuity();
    clock.sample(500,1_000_500,1900,true,1);
    clock.sample(10000,1_010_000,3900,true,1); clock.finish();
    assertTrue(heard.isEmpty());
  }
  @Test public void pauseSleepAndDuplicateCallbacksCannotRepeatAnEvent() {
    play(0,1500,0,1); clock.sample(1500,1_001_500,1500,false,1);
    clock.sample(1600,1_001_600,1500,false,1); clock.finish();
    assertEquals(Arrays.asList(0),heard);
  }
  @Test public void supportsDoubleSpeedAndCoarseNativeClock() {
    for(int i=0;i<=40;i++) clock.sample(i*50,1_000_000+i*50,(i/4)*400,true,2);
    clock.finish(); assertEquals(Arrays.asList(0,1),heard);
  }
  @Test public void pausedPositionChangesNeverEarnCredit() {
    clock.sample(0,1_000_000,0,false,1);
    clock.sample(1000,1_001_000,1000,false,1);
    clock.finish(); assertTrue(heard.isEmpty());
  }
  @Test public void overlapClippingDoesNotLowerTheOriginalCoverageThreshold() {
    HeardClock overlap=new HeardClock(new long[]{0,1000},new long[]{1000,2000},new long[]{10000,1000},(i,w)->heard.add(i));
    for(int i=0;i<=20;i++)overlap.sample(i*100,1_000_000+i*100,i*100,true,1);
    overlap.finish();assertEquals(Arrays.asList(1),heard);
  }
}
