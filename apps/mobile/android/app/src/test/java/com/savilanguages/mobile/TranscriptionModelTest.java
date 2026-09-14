package com.savilanguages.mobile;
import org.junit.Test;
import java.io.File;
import java.nio.file.Files;
import static org.junit.Assert.*;
public class TranscriptionModelTest {
 @Test public void rejectsCorruptAndMissingModel() throws Exception {
  File file=File.createTempFile("savi-model-test",".bin");
  try {Files.write(file.toPath(),new byte[]{1,2,3});assertFalse(TranscriptionModel.valid(file));}
  finally {file.delete();}
  assertFalse(TranscriptionModel.valid(file));
 }
}
