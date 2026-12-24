package com.savilanguages.mobile;
import org.junit.Test;
import java.io.File;
import java.nio.file.Files;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import static org.junit.Assert.*;
public class CaptureWavWriterTest {
 @Test public void finalizesExactPcmAndDuration() throws Exception {
  File file=File.createTempFile("savi-capture-test", ".wav");
  try {
   CaptureWavWriter writer=new CaptureWavWriter(file, 32000);
   short[] samples=new short[16000];samples[0]=-32768;samples[1]=32767;
   assertEquals(16000,writer.write(samples,samples.length));
   assertEquals(1000,writer.durationMs());writer.finish();writer.finish();
   byte[] data=Files.readAllBytes(file.toPath());ByteBuffer bytes=ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
   assertEquals(32044,data.length);assertEquals(32036,bytes.getInt(4));
   assertEquals(16000,bytes.getInt(24));assertEquals(32000,bytes.getInt(40));
   assertEquals(-32768,bytes.getShort(44));assertEquals(32767,bytes.getShort(46));
  } finally {file.delete();}
 }
 @Test public void boundsWritesAndDiscardsUnfinishedAudio() throws Exception {
  File file=File.createTempFile("savi-capture-test", ".wav");
  CaptureWavWriter writer=new CaptureWavWriter(file, 4);
  assertEquals(2,writer.write(new short[]{1,2,3,4},4));
  assertEquals(0,writer.write(new short[]{5},1));
  writer.discard();assertFalse(file.exists());
 }
 @Test public void separatesSilenceFromAudibleSamples() throws Exception {
  File file=File.createTempFile("savi-capture-test", ".wav");
  CaptureWavWriter writer=new CaptureWavWriter(file, 32000);
  try {writer.write(new short[100],100);assertFalse(writer.hasAudibleAudio());writer.write(new short[]{16000},1);assertTrue(writer.hasAudibleAudio());}
  finally{writer.discard();}
 }
}
