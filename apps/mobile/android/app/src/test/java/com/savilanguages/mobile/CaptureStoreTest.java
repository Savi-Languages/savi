package com.savilanguages.mobile;
import org.junit.Test;
import org.junit.Rule;
import org.junit.rules.TemporaryFolder;
import java.io.File;
import static org.junit.Assert.*;

public class CaptureStoreTest {
  @Rule public TemporaryFolder temp = new TemporaryFolder();
  @Test public void interruptedPartReportsAllWrittenSamples() throws Exception {
    CaptureStore store = new CaptureStore(temp.getRoot(), "owner");
    String id = store.create();
    CaptureWavWriter writer = new CaptureWavWriter(store.audio(id), 64000);
    try {
      writer.write(new short[16000], 16000);
      writer.write(new short[8000], 8000);
      assertEquals("recording", store.list(id).get(0).state);
      assertEquals(0, store.list(id).get(0).durationMs);
      // Simulate restart before the next header checkpoint or finish.
      CaptureStore.Entry part = store.list(null).get(0);
      assertEquals("interrupted", part.state);
      assertEquals(1500, part.durationMs);
      assertEquals(48044, store.audio(id).length());
    } finally {
      writer.finish();
    }
  }
  @Test public void isolatesOwnersAndRejectsTraversal() throws Exception {
    CaptureStore a = new CaptureStore(temp.getRoot(), "owner-a"), b = new CaptureStore(temp.getRoot(), "owner-b");
    String id=a.create();
    assertEquals(1,a.list(id).size());assertEquals(0,b.list(null).size());
    try {a.audio("../outside");fail();}catch(IllegalArgumentException expected){}
    assertNotEquals(a.audio(id),b.audio(id));
  }
  @Test public void interruptedCaptureIsRetainedWithoutPretendingSuccess() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");String id=store.create();
    assertEquals("recording",store.list(id).get(0).state);
    assertEquals("interrupted",store.list(null).get(0).state);
    CaptureWavWriter out=new CaptureWavWriter(store.audio(id),32000);
    out.write(new short[]{1000,1000,1000},3);out.finish();
    store.finish(id,1,true,"");
    assertEquals("ready",store.list(null).get(0).state);
    assertEquals(1,store.list(null).get(0).durationMs);
    store.remove(id,null);assertTrue(store.list(null).isEmpty());
  }
  @Test public void activeRecordingCannotBeDeleted() throws Exception {
    CaptureStore store=new CaptureStore(temp.getRoot(),"owner");String id=store.create();
    try {store.remove(id,id);fail();}catch(IllegalStateException expected){}
    assertEquals(1,store.list(id).size());
  }
}
