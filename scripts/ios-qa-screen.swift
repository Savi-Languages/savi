import Foundation
import Vision

// The simulator contains only the bundled QA fixture. Read the rendered
// interface on the host so a blank WebView cannot pass a process check.
let image = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
request.recognitionLanguages = ["en-US"]
try VNImageRequestHandler(url: image, options: [:]).perform([request])
for observation in request.results ?? [] {
    if let text = observation.topCandidates(1).first {
        print(text.string)
    }
}
