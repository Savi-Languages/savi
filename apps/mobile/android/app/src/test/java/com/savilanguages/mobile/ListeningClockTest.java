package com.savilanguages.mobile;

import static org.junit.Assert.*;
import java.util.*;
import org.junit.Test;

public class ListeningClockTest {
  @Test public void coarseMediaClockDoesNotLoseTheIntervalsBetweenItsUpdates() {
    List<ListeningClock.Block> rows=new ArrayList<>();
    ListeningClock clock=new ListeningClock(rows::add);
    for(int i=0;i<=200;i++) clock.sample(i*50,1_000_000+i*50,(i/4)*200,true,1);
    clock.finish();
    assertEquals(10_000,rows.get(0).engagedMs);
  }
  @Test public void bufferingAndResumingDoNotCountThePausedGap() {
    List<ListeningClock.Block> rows=new ArrayList<>();
    ListeningClock clock=new ListeningClock(rows::add);
    for(int i=0;i<=60;i++) clock.sample(i*100,1_000_000+i*100,i*100,true,1);
    clock.sample(6000,1_006_000,6000,false,1);
    clock.sample(100_000,1_100_000,6000,true,1);
    for(int i=1;i<=60;i++) clock.sample(100_000+i*100,1_100_000+i*100,6000+i*100,true,1);
    clock.finish();
    assertEquals(2,rows.size());assertEquals(12_000,rows.stream().mapToLong(b->b.engagedMs).sum());
  }
  @Test public void countsRealTimeAtDoubleSpeedAndStopsAtPause() {
    List<ListeningClock.Block> rows=new ArrayList<>();
    ListeningClock clock=new ListeningClock(rows::add);
    for(int i=0;i<=100;i++) clock.sample(i*100, 1_000_000+i*100, i*200, true, 2);
    clock.sample(10_000,1_010_000,20_000,false,2);
    clock.sample(60_000,1_060_000,20_000,false,2);
    assertEquals(1, rows.size()); assertEquals(10_000, rows.get(0).engagedMs);
  }
  @Test public void seeksStallsAndSuspendedSamplingDoNotMintTime() {
    List<ListeningClock.Block> rows=new ArrayList<>();
    ListeningClock clock=new ListeningClock(rows::add);
    for(int i=0;i<=60;i++) clock.sample(i*100, 1_000_000+i*100,i*100,true,1);
    clock.discontinuity();
    clock.sample(6100,1_006_100,200_000,true,1);
    clock.sample(6200,1_006_200,200_000,true,1); // stalled clock
    clock.sample(60_000,1_060_000,260_000,true,1); // service itself suspended
    clock.finish();
    assertEquals(6000, rows.stream().mapToLong(b->b.engagedMs).sum());
  }
  @Test public void chunksAtFiveMinutesAndCreatesNewIds() {
    List<ListeningClock.Block> rows=new ArrayList<>();
    ListeningClock clock=new ListeningClock(rows::add);
    for(int i=0;i<=610;i++) clock.sample(i*1000,1_000_000+i*1000,i*1000,true,1);
    clock.finish();
    assertEquals(3, rows.size());
    assertEquals(610_000,rows.stream().mapToLong(b->b.engagedMs).sum());
    assertEquals(3,rows.stream().map(b->b.id).distinct().count());
    for(ListeningClock.Block b:rows) assertTrue(b.engagedMs<=300_000);
  }
  @Test public void wallClockCorrectionNeverMakesAnInvalidOrInflatedSession() {
    List<ListeningClock.Block> rows=new ArrayList<>();
    ListeningClock clock=new ListeningClock(rows::add);
    for(int i=0;i<=100;i++) clock.sample(i*100,1_000_000-i*100,i*100,true,1);
    clock.finish();
    assertEquals(10_000,rows.get(0).engagedMs);
    assertTrue(rows.get(0).endedAtMs-rows.get(0).startedAtMs>=10_000);
  }
}
