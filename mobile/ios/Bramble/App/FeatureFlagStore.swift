import BrambleCore
import Foundation
import Observation

/// Remote feature flags (wallet-core A16): the core's `FeatureFlags` over the wallet data
/// directory, published per network for the screens that hide a journey's entry.
///
/// The core verifies the signed document and owns every rule: the bundled defaults, the throttle,
/// expiry and kills. This type only moves the one GET the core describes through the bounded
/// transport (HTTPS only, ephemeral, no redirects) and reads the snapshot back. Before any fetch,
/// and after a refused or failed one, the snapshot is the core's bundled defaults.
@MainActor
@Observable
final class FeatureFlagStore {
    /// The swap journey's kill switch (kill-only, bundled on).
    static let swap = "swap.enabled"
    /// Seconds between forced refreshes while the app is in the foreground (30 minutes).
    private static let refreshSeconds: Int64 = 1_800

    /// The core's last snapshot for each network.
    private(set) var snapshots: [NetworkId: FeatureFlagSnapshot] = [:]
    @ObservationIgnored private let flags: any FeatureFlagsProtocol
    @ObservationIgnored private let transport: any PortfolioTransport
    @ObservationIgnored private let clock: @Sendable () -> Double

    /// `clock` is wall-clock epoch milliseconds (the portfolio's clock in the app).
    init(flags: any FeatureFlagsProtocol, transport: any PortfolioTransport, clock: @escaping @Sendable () -> Double) {
        self.flags = flags
        self.transport = transport
        self.clock = clock
        publish()
    }

    /// Whether `flag` is on for `network`, as the core's last snapshot says.
    func enabled(_ flag: String, on network: NetworkId) -> Bool {
        snapshots[network]?.flags[flag] == true
    }

    /// Runs while the app is in the foreground: a forced refresh now and every 30 minutes, until
    /// the task is cancelled (the app left the foreground).
    func whileForeground() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(Self.refreshSeconds))
        }
    }

    /// One forced refresh. The core answers nil while a request is outstanding or its state cannot
    /// be read; then nothing is sent. The snapshot is re-read either way, so an expired document
    /// falls back without a fetch.
    func refresh() async {
        if let request = flags.refresh(nowMs: clock(), force: true) {
            let outcome = await transport.perform(request)
            _ = flags.answer(outcome: outcome, nowMs: clock())
        }
        publish()
    }

    private func publish() {
        let now = clock()
        snapshots = [
            .mainnet: flags.snapshot(chain: "SN_MAIN", version: nil, nowMs: now),
            .sepolia: flags.snapshot(chain: "SN_SEPOLIA", version: nil, nowMs: now)
        ]
    }
}
