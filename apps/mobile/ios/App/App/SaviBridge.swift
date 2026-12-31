import AVFoundation
import Capacitor

class SaviBridge: CAPBridgeViewController {
  override func capacitorDidLoad() {
    bridge?.registerPluginInstance(SaviCredentials())
    bridge?.registerPluginInstance(SaviPlayback())
    bridge?.registerPluginInstance(SaviMedia())
    bridge?.registerPluginInstance(SaviSpeech())
    bridge?.registerPluginInstance(SaviLocalTranscription())
    bridge?.registerPluginInstance(SaviCapture())
    bridge?.registerPluginInstance(SaviInbox())
    // Native AVPlayer owns audio in the foreground and background.
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
    try? AVAudioSession.sharedInstance().setActive(true)
  }
}
