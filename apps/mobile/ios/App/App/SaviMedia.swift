import AVFoundation
import Capacitor
import CryptoKit
import Foundation

@objc(SaviMedia) public class SaviMedia: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SaviMedia"
  public let jsName = "SaviMedia"
  public let pluginMethods: [CAPPluginMethod] = ["buildReel","inspectFile"].map {CAPPluginMethod(name:$0,returnType:CAPPluginReturnPromise)}
  @objc func inspectFile(_ call: CAPPluginCall) {
    DispatchQueue.global(qos:.utility).async {
      do {
        guard let raw=call.getString("url"),let url=URL(string:raw),url.isFileURL else {throw NSError(domain:"Savi",code:1)}
        let path=url.resolvingSymlinksInPath().standardizedFileURL.path
        let root=URL(fileURLWithPath:NSHomeDirectory()).resolvingSymlinksInPath().standardizedFileURL.path+"/"
        guard path.hasPrefix(root) else {throw NSError(domain:"Savi",code:2)}
        let file=try FileHandle(forReadingFrom:URL(fileURLWithPath:path));defer {try? file.close()}
        var hash=Insecure.MD5(),bytes=0
        while let chunk=try file.read(upToCount:65536),!chunk.isEmpty {hash.update(data:chunk);bytes+=chunk.count}
        call.resolve(["bytes":bytes,"md5":hash.finalize().map{String(format:"%02x",$0)}.joined()])
      } catch {call.reject("The downloaded file could not be verified")}
    }
  }
  private var busy = false
  @objc func buildReel(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard !self.busy else {call.reject("A recap is already being built");return}
      guard let raw=call.getString("url"), let input=URL(string:raw),
        let segments=call.getArray("segments",JSObject.self), !segments.isEmpty,segments.count<=128
      else {call.reject("Missing recap audio or segments");return}
      var source=input
      if let range=raw.range(of:"/_capacitor_file_") {
        source=URL(fileURLWithPath:String(raw[range.upperBound...]).removingPercentEncoding ?? "")
      }
      let path=source.resolvingSymlinksInPath().standardizedFileURL.path
      let root=URL(fileURLWithPath:NSHomeDirectory()).resolvingSymlinksInPath().standardizedFileURL.path+"/"
      guard source.isFileURL,path.hasPrefix(root) else {call.reject("Use downloaded audio");return}
      self.busy=true
      Task { @MainActor in
        var output:URL?
        defer {self.busy=false}
        do {
          let asset=AVURLAsset(url:source)
          guard let sourceTrack=try await asset.loadTracks(withMediaType:.audio).first else {throw NSError(domain:"Savi",code:1)}
          let duration=try await asset.load(.duration).seconds*1000
          let composition=AVMutableComposition()
          guard let track=composition.addMutableTrack(withMediaType:.audio,preferredTrackID:kCMPersistentTrackID_Invalid) else {throw NSError(domain:"Savi",code:2)}
          var cursor=CMTime.zero
          var clips=0
          for segment in segments {
            if let gap=segment["silenceMs"] as? Double {
              guard gap.isFinite,gap>0,gap<=10000 else {throw NSError(domain:"Savi",code:3)}
              let time=CMTime(seconds:gap/1000,preferredTimescale:44100)
              track.insertEmptyTimeRange(CMTimeRange(start:cursor,duration:time))
              cursor=cursor+time
            } else {
              guard let start=segment["startMs"] as? Double,let end=segment["endMs"] as? Double,
                start.isFinite,end.isFinite,start>=0,end>start,end<=duration+50 else {throw NSError(domain:"Savi",code:4)}
              let range=CMTimeRange(start:CMTime(seconds:start/1000,preferredTimescale:44100),duration:CMTime(seconds:(end-start)/1000,preferredTimescale:44100))
              try track.insertTimeRange(range,of:sourceTrack,at:cursor)
              cursor=cursor+range.duration;clips+=1
            }
            guard cursor.seconds<=900 else {throw NSError(domain:"Savi",code:5)}
          }
          guard clips>0 else {throw NSError(domain:"Savi",code:6)}
          let dir=FileManager.default.temporaryDirectory.appendingPathComponent("recaps",isDirectory:true)
          try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
          let target=dir.appendingPathComponent(UUID().uuidString+".m4a");output=target
          guard let exporter=AVAssetExportSession(asset:composition,presetName:AVAssetExportPresetAppleM4A) else {throw NSError(domain:"Savi",code:7)}
          exporter.outputURL=target;exporter.outputFileType = .m4a
          await exporter.export()
          guard exporter.status == .completed else {throw exporter.error ?? NSError(domain:"Savi",code:8)}
          call.resolve(["url":target.absoluteString,"durationMs":cursor.seconds*1000])
        } catch {
          if let output {try? FileManager.default.removeItem(at:output)}
          call.reject("Recap audio could not be built")
        }
      }
    }
  }
}
