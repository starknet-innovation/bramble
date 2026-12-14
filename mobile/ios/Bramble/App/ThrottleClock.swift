import Foundation

/// Unit sizes for the throttle countdown.
private enum ThrottleClock {
    static let millisecondsPerSecond: UInt64 = 1_000
    static let secondsPerMinute = 60
    static let secondsPerHour = 3_600
}

/// "Too many attempts. Try again in 1:59." for a remaining delay.
func throttledText(ms milliseconds: UInt64) -> String {
    // Rounds up, so a partial second still shows as one.
    let perSecond = ThrottleClock.millisecondsPerSecond
    let seconds = Int((milliseconds + perSecond - 1) / perSecond)
    let minute = ThrottleClock.secondsPerMinute, hour = ThrottleClock.secondsPerHour
    let clockSeconds = String(format: "%02d", seconds % minute)
    let time = seconds >= hour
        ? "\(seconds / hour):\(String(format: "%02d", seconds % hour / minute)):\(clockSeconds)"
        : "\(seconds / minute):\(clockSeconds)"
    return BrambleCopy.throttled.replacingOccurrences(of: "{time}", with: time)
}
