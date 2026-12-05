package com.savilanguages.mobile;
import java.io.File;
import java.io.FileInputStream;
import java.security.MessageDigest;
final class TranscriptionModel {
  static final class Spec {
    final long bytes, memoryBytes; final String hash;
    Spec(long bytes,String hash,long memoryBytes){this.bytes=bytes;this.hash=hash;this.memoryBytes=memoryBytes;}
  }
  static Spec spec(String id) {
    switch(id) {
      case "native-tiny": return new Spec(77691713L,"be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21",384L*1024*1024);
      case "native-tiny-q5": return new Spec(32152673L,"818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",384L*1024*1024);
      case "native-small": return new Spec(190085487L,"ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",768L*1024*1024);
      case "native-medium": return new Spec(539212467L,"19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f",1536L*1024*1024);
      case "native-turbo": return new Spec(574041195L,"394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",1536L*1024*1024);
      default: throw new IllegalArgumentException("Choose an available on-device speech model");
    }
  }
  static void requireCapacity(String id,long memory,long disk,boolean download) {
    Spec spec=spec(id);
    if(memory<spec.memoryBytes)throw new IllegalArgumentException("Not enough available memory for this speech model. Close other apps or choose a smaller model.");
    if(download&&disk<spec.bytes+64L*1024*1024)throw new IllegalArgumentException("Not enough free storage to download this speech model.");
  }
  static boolean valid(File file) throws Exception { return valid(file,"native-tiny"); }
  static boolean valid(File file,String id) throws Exception {
    Spec spec=spec(id);
    if(file.length()!=spec.bytes)return false;
    MessageDigest digest=MessageDigest.getInstance("SHA-256");
    try(FileInputStream input=new FileInputStream(file)){
      byte[] bytes=new byte[65536];int count;
      while((count=input.read(bytes))!=-1)digest.update(bytes,0,count);
    }
    StringBuilder hex=new StringBuilder();for(byte b:digest.digest())hex.append(String.format("%02x",b&255));
    return hex.toString().equals(spec.hash);
  }
}
