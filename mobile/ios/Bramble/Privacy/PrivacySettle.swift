import Foundation

/// When `WalletStore.settlePrivacy` re-reads, as the extension's settle poll schedules it: the burst
/// (`SETTLE_BURST_DELAYS_MS`, 0.5 s and 1.5 s after the write), then 3 s after each read finishes
/// (`SETTLE_POLL_INTERVAL_MS`), until two minutes from the write (`SETTLE_WINDOW_MS`).
enum PrivacySettle {
    private static let burstMs = [500, 1_500]
    private static let tickMs = 3_000
    private static let windowMs = 120_000

    /// When read number `index` (from 0) is due, given the write at `start` and the clock `now`,
    /// once the previous read has finished; nil once the window has closed.
    static func due(
        _ index: Int,
        start: ContinuousClock.Instant,
        now: ContinuousClock.Instant
    ) -> ContinuousClock.Instant? {
        let due = index < burstMs.count ? start + .milliseconds(burstMs[index]) : now + .milliseconds(tickMs)
        return due - start < .milliseconds(windowMs) ? due : nil
    }
}
