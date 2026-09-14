package com.savilanguages.mobile;
import java.io.File;
import java.io.FileInputStream;
import java.security.MessageDigest;
final class TranscriptionModel {
  static boolean valid(File file) throws Exception {
    if(file.length()!=77691713L)return false;
    MessageDigest digest=MessageDigest.getInstance("SHA-256");
    try(FileInputStream input=new FileInputStream(file)){
      byte[] bytes=new byte[65536];int count;
      while((count=input.read(bytes))!=-1)digest.update(bytes,0,count);
    }
    StringBuilder hex=new StringBuilder();for(byte b:digest.digest())hex.append(String.format("%02x",b&255));
    return hex.toString().equals("be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21");
  }
}
