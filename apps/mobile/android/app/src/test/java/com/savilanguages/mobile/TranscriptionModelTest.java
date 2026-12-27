package com.savilanguages.mobile;
import org.junit.Test;
import java.io.File;
import java.nio.file.Files;
import static org.junit.Assert.*;
public class TranscriptionModelTest {
 @Test public void rejectsUnknownAndInsufficientResources() {
  assertThrows(IllegalArgumentException.class,()->TranscriptionModel.spec("../../model"));
  assertThrows(IllegalArgumentException.class,()->TranscriptionModel.requireCapacity("native-medium",1024,Long.MAX_VALUE,false));
  assertThrows(IllegalArgumentException.class,()->TranscriptionModel.requireCapacity("native-small",Long.MAX_VALUE,1024,true));
  TranscriptionModel.requireCapacity("native-small",Long.MAX_VALUE,0,false);
 }
 @Test public void rejectsCorruptAndMissingModel() throws Exception {
  File file=File.createTempFile("savi-model-test",".bin");
  try {Files.write(file.toPath(),new byte[]{1,2,3});assertFalse(TranscriptionModel.valid(file));}
  finally {file.delete();}
  assertFalse(TranscriptionModel.valid(file));
 }
 @Test public void compactTinyFitsAlongsideTheOriginalModel() {
  TranscriptionModel.Spec original = TranscriptionModel.spec("native-tiny");
  TranscriptionModel.Spec compact = TranscriptionModel.spec("native-tiny-q5");
  assertEquals(32152673L, compact.bytes);
  assertEquals(original.memoryBytes, compact.memoryBytes);
  assertNotEquals(original.hash, compact.hash);
  long available = compact.bytes + 64L * 1024 * 1024;
  TranscriptionModel.requireCapacity("native-tiny-q5", compact.memoryBytes, available, true);
  assertThrows(IllegalArgumentException.class,
    () -> TranscriptionModel.requireCapacity("native-tiny", original.memoryBytes, available, true));
 }
}
