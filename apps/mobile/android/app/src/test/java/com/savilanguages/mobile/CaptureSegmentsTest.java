package com.savilanguages.mobile;
import org.junit.Test;
import org.junit.Rule;
import org.junit.rules.TemporaryFolder;
import java.io.*;
import java.nio.*;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import static org.junit.Assert.*;
public class CaptureSegmentsTest {
  @Test public void notificationFollowsPartBoundaries() {
    assertEquals("Part 1 of 24",new CaptureProgress(0).label());
    assertEquals(599,new CaptureProgress(599999).seconds);
    assertEquals("Part 2 of 24",new CaptureProgress(600000).label());
    assertEquals(0,new CaptureProgress(600000).seconds);
    assertEquals("Part 24 of 24",
        new CaptureProgress(CaptureSegments.SESSION_MS).label());
    assertEquals(600,new CaptureProgress(CaptureSegments.SESSION_MS).seconds);
  }
  @Rule public TemporaryFolder temp=new TemporaryFolder();
  private List<CaptureStore.Entry> parts(CaptureStore store) throws Exception {
    List<CaptureStore.Entry> entries=store.list(null);entries.sort(Comparator.comparingInt(e->e.partNumber));return entries;
  }
  @Test public void retainsEverySampleAcrossBoundariesAndSharesOneSession() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");
    CaptureSegments out=new CaptureSegments(store,8,100);
    short[] samples={1000,1001,1002,1003,1004,1005,1006,1007,1008,1009,1010};
    assertEquals(11,out.write(samples,samples.length));out.finish("");
    List<CaptureStore.Entry> entries=parts(store);assertEquals(3,entries.size());
    int cursor=0;
    for(int i=0;i<entries.size();i++) {
      CaptureStore.Entry e=entries.get(i);assertEquals(i+1,e.partNumber);assertEquals(out.sessionId,e.sessionId);assertEquals("ready",e.state);
      byte[] bytes=Files.readAllBytes(store.audio(e.id).toPath());ByteBuffer wav=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
      assertEquals(bytes.length-44,wav.getInt(40));assertTrue(bytes.length<=52);
      for(int at=44;at<bytes.length;at+=2)assertEquals(samples[cursor++],wav.getShort(at));
    }
    assertEquals(samples.length,cursor);
  }
  @Test public void doesNotCreateAnEmptyTrailingPartAtAnExactBoundary() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");CaptureSegments out=new CaptureSegments(store,8,100);
    out.write(new short[]{1000,1000,1000,1000},4);out.finish("");out.finish("");
    assertEquals(1,parts(store).size());assertEquals("",out.currentId());
  }
  @Test public void boundsTheWholeSessionWithoutOverflowOrExtraParts() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");CaptureSegments out=new CaptureSegments(store,8,20);
    assertEquals(10,out.write(new short[30],30));assertTrue(out.full());assertEquals(0,out.write(new short[]{1},1));out.finish("");
    long total=0;for(CaptureStore.Entry e:parts(store)){total+=store.audio(e.id).length()-44;assertEquals("silent",e.state);}assertEquals(20,total);
  }
  @Test public void keepsCompletedPartsWhenTheNextPartCannotOpen() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");AtomicInteger opened=new AtomicInteger();
    CaptureSegments out=new CaptureSegments(store,8,100,(file,limit)->{if(opened.incrementAndGet()==3)throw new IOException("disk full");return new CaptureWavWriter(file,limit);});
    try{out.write(new short[]{1000,1000,1000,1000,1000,1000,1000,1000,1000},9);fail();}catch(IOException expected){}
    out.finish("disk full");List<CaptureStore.Entry> entries=parts(store);assertEquals(3,entries.size());
    assertEquals("ready",entries.get(0).state);assertEquals("ready",entries.get(1).state);assertEquals("error",entries.get(2).state);
    assertEquals(52,store.audio(entries.get(0).id).length());assertEquals(52,store.audio(entries.get(1).id).length());
  }
  @Test public void finalizesAnInterruptedPartialPartWithoutChangingEarlierParts() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");CaptureSegments out=new CaptureSegments(store,32000,64000);
    short[] samples=new short[24000];Arrays.fill(samples,(short)1000);out.write(samples,samples.length);
    String active=out.currentId();assertEquals("recording",store.list(active).stream().filter(e->e.id.equals(active)).findFirst().get().state);
    out.finish("projection stopped unexpectedly");List<CaptureStore.Entry> entries=parts(store);
    assertEquals(1500,out.durationMs());assertEquals(1000,entries.get(0).durationMs);assertEquals("ready",entries.get(0).state);
    assertEquals(500,entries.get(1).durationMs);assertEquals("error",entries.get(1).state);
  }
  @Test public void hasAnIndependentPlayableCheckpointDuringTheNextPart() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");CaptureSegments out=new CaptureSegments(store,32000,128000);
    short[] samples=new short[40000];Arrays.fill(samples,(short)2000);out.write(samples,samples.length);
    List<CaptureStore.Entry> entries=parts(store);
    assertEquals(3,entries.size());assertEquals("ready",entries.get(0).state);assertEquals("ready",entries.get(1).state);
    assertEquals("interrupted",entries.get(2).state);
    byte[] first=Files.readAllBytes(store.audio(entries.get(0).id).toPath());
    assertEquals(32000,ByteBuffer.wrap(first).order(ByteOrder.LITTLE_ENDIAN).getInt(40));
    out.finish("process interruption");
    assertArrayEquals(first,Files.readAllBytes(store.audio(entries.get(0).id).toPath()));
  }
  @Test public void guardsTheActivePartBeforePublishingItsFileAndKeepsLegacyEntries() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");String legacy=store.create();store.finish(legacy,100,true,"");
    CaptureSegments[] ref=new CaptureSegments[1];
    ref[0]=new CaptureSegments(store,8,100,(file,limit)->{
      String active=ref[0].currentId();assertFalse(active.isEmpty());assertEquals(file,store.audio(active));
      try{store.remove(active,active);fail();}catch(IllegalStateException expected){}
      return new CaptureWavWriter(file,limit);
    });
    ref[0].write(new short[]{1000},1);ref[0].finish("");
    CaptureStore.Entry old=store.list(null).stream().filter(e->e.id.equals(legacy)).findFirst().get();
    assertEquals("",old.sessionId);assertEquals(0,old.partNumber);assertEquals("ready",old.state);
    assertEquals(0,new CaptureStore(temp.getRoot(),"other-owner").list(null).size());
  }
}
