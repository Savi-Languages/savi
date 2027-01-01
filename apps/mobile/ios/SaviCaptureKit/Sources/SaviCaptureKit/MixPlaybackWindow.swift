/// Half-open source interval for a mix. Its saved cursor may be mid-line.
public struct MixPlaybackWindow {
  private let start: Double
  private let end: Double

  public init?(startMs: Double, endMs: Double) {
    guard startMs.isFinite, endMs.isFinite, startMs >= 0,
      endMs - startMs >= 1 else { return nil }
    start = startMs / 1000
    end = endMs / 1000
  }

  public func seek(_ seconds: Double, duration: Double) -> Double {
    let last = end - 0.001
    let limit = duration.isFinite && duration > 0 ? min(duration, last) : last
    return seconds.isFinite ? max(start, min(seconds, limit)) : start
  }

  public func canResume(_ seconds: Double) -> Bool {
    seconds >= start && seconds < end
  }
}
