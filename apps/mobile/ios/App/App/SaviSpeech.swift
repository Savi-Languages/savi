import AVFoundation
import Capacitor
import Foundation

@objc(SaviSpeech) public class SaviSpeech:CAPPlugin,CAPBridgedPlugin,AVSpeechSynthesizerDelegate {
 public let identifier="SaviSpeech"
 public let jsName="SaviSpeech"
 public let pluginMethods:[CAPPluginMethod]=["voices","speak","stop"].map{CAPPluginMethod(name:$0,returnType:CAPPluginReturnPromise)}
 private static weak var active:SaviSpeech?
 static func pauseForCapture(){active?.cancel()}
 private let synth=AVSpeechSynthesizer()
 private var pending:CAPPluginCall?
 private var current:AVSpeechUtterance?
 private var started = false
 @objc func voices(_ call:CAPPluginCall) {
  DispatchQueue.main.async {
   call.resolve(["voices":AVSpeechSynthesisVoice.speechVoices().map{["lang":$0.language,"name":$0.name,"localService":true] as [String:Any]}])
  }
 }
 private func cancel() {
  let call = pending
  pending = nil
  current = nil
  synth.stopSpeaking(at: .immediate)
  call?.resolve(["started": started])
 }
 @objc func speak(_ call:CAPPluginCall) {
  DispatchQueue.main.async { [self] in
   let text=call.getString("text") ?? "",lang=call.getString("lang") ?? ""
   guard !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,text.count<=4000 else {call.reject("Speech text is empty or too long");return}
   let voices=AVSpeechSynthesisVoice.speechVoices()
   let voice=voices.first{$0.language.caseInsensitiveCompare(lang) == .orderedSame} ?? voices.first{$0.language.split(separator:"-").first?.lowercased()==lang.split(separator:"-").first?.lowercased()}
   guard let voice else {call.reject("No installed voice for this language");return}
   do {try SaviCapture.beforePlayback()} catch {call.reject(error.localizedDescription);return}
   Self.active=self
   cancel();SaviPlayback.pauseForSpeech();synth.delegate=self
   try? AVAudioSession.sharedInstance().setActive(true)
   let utterance=AVSpeechUtterance(string:text);utterance.voice=voice
   current=utterance;pending=call;started=false;synth.speak(utterance)
  }
 }
 @objc func stop(_ call:CAPPluginCall){DispatchQueue.main.async{self.cancel();call.resolve()}}
 public func speechSynthesizer(
  _ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance
 ) {
  guard current === utterance else { return }
  started = true
  if let id = pending?.getString("requestId") {
   notifyListeners("speechStarted", data: ["requestId": id])
  }
 }
 private func finish(_ utterance: AVSpeechUtterance) {
  guard current === utterance else { return }
  let call = pending
  pending = nil
  current = nil
  call?.resolve(["started": started])
 }
 public func speechSynthesizer(
  _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
 ) { finish(utterance) }
 public func speechSynthesizer(
  _ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance
 ) { finish(utterance) }
}
