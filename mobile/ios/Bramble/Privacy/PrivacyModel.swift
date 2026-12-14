import BrambleCore
import Observation

/// The selected account's private-balance reading (the extension's `PrivacyDisclosureState`).
/// Holds public results only: the registration flag, per-token totals, and the pool fee. Swift
/// never derives or reads the viewing key, but it does cross FFI once per discovery request,
/// inside the opaque `Post` body the driver sends and then wipes (docs/privacy.md §1.1, §5: the
/// owner-approved exemption). Nothing here is persisted. `reset()` runs synchronously on lock,
/// account switch and network switch, a read that finishes after a reset is dropped, and the core
/// ignores a reading taken on another network (the extension's scope guard).
@MainActor
@Observable
final class PrivacyModel {
    private(set) var reading: PrivacyReading = .idle
    private(set) var state: PrivacyState?
    private var plan: PrivacyReadPlan?
    private var task: Task<PrivacyStep?, Never>?
    private var generation = 0
    private var scope: (network: NetworkId, accountId: String)?
    /// The running settle poll (`WalletStore.settlePrivacy`); `reset` cancels it.
    var settle: Task<Void, Never>?

    /// Forgets the reading unless it belongs to this network and account, so nothing from the
    /// previous scope shows while the new one loads.
    func retain(network: NetworkId, accountId: String?) {
        guard let scope, scope.network == network, scope.accountId == accountId else {
            reset()
            return
        }
    }

    /// Stops the settle poll, closes any read in flight and forgets the last reading.
    func reset() {
        settle?.cancel()
        settle = nil
        clear()
    }

    private func clear() {
        cancelRead()
        reading = .idle
        state = nil
        scope = nil
    }

    private func cancelRead() {
        plan?.cancel()
        plan = nil
        task?.cancel()
        task = nil
        generation += 1
    }

    /// Reads registration, private totals and the pool fee for one account record. An unrouted network
    /// (Sepolia, or any OHTTP network) settles as `unconfigured` without creating a plan. The read
    /// covers `preferences`' tracked tokens and the curated untracked ones, and tracks a curated
    /// token held privately (`trackPrivatelyHeldTokens`). True when it finished, so the caller
    /// saves the preferences. `prepare` opens another account's plan instead (a shared account's,
    /// `prepareMultisigPrivacyRead`); a throw reads as a failed read.
    @discardableResult
    func refresh(
        core: WalletCore,
        network: NetworkInfo,
        accountId: String,
        preferences: TokenPreferences,
        rpc: RpcTransport,
        transports: (privacy: PrivacyTransport, rpc: RpcTransport)? = nil,
        quiet: Bool = false,
        prepare: (() throws -> PrivacyReadPlan)? = nil
    ) async -> Bool {
        // A quiet re-read (the settle poll) keeps the reading on screen and applies only a success,
        // as the extension's settle poll does. It skips while an ordinary read is loading, which
        // it would otherwise discard and leave the reading at loading.
        if quiet, reading == .loading { return false }
        if quiet { cancelRead() } else { clear() }
        let started = generation
        scope = (network.network, accountId)
        guard privacyConfigured(network: network.network) else {
            reading = .unconfigured
            return false
        }
        let open = prepare ?? { try core.preparePrivacyRead(accountId: accountId, preferences: preferences) }
        guard let prepared = try? open() else {
            if !quiet { reading = .failed }
            return false
        }
        plan = prepared
        if !quiet { reading = .loading }
        let chosen = transports ?? PrivacyTransports.launch(rpc: rpc)
        let driver = PrivacyDriver(plan: prepared, network: network, privacy: chosen.privacy, rpc: chosen.rpc)
        let work = Task { try? await driver.run() }
        task = work
        let step = await work.value
        guard started == generation else { return false }
        self.plan = nil
        task = nil
        if case let .finished(state) = step {
            self.state = state
            reading = .settled(registration: state.registration)
            return true
        }
        if case .failed(.otherWallet) = step {
            // Another wallet registered the account: a final answer, recorded even on a quiet read.
            self.state = nil
            reading = .otherWallet
        } else if !quiet {
            reading = .failed
        }
        return false
    }
}
