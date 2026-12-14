import BrambleCore
import Observation

/// Runs "Find your accounts" (`recovery-account-ui.ts`) over the core's sans-IO scan: asks the
/// core for bodies, moves them through a transport, hands the answers back, and keeps the user's
/// picks. The core derives every address and judges every answer; this type holds no secret and
/// never supplies an address to restore, only `(family, index, class)` coordinates.
@MainActor
@Observable
final class RecoveryScanDriver {
    private(set) var candidates: [RecoveryCandidate] = []
    private(set) var status = "Ready to search."
    private(set) var complete = false
    private(set) var scanning = false
    private(set) var failed = false
    /// True while the picks are written; the scan controls wait.
    private(set) var restoring = false
    private(set) var selected: Set<String> = []
    private var seen: Set<String> = []
    private var generation = 0
    /// The scan the driver runs (`run`), so `cancel` can stop it and a new one can wait for it.
    private var work: Task<Void, Never>?
    private let core: WalletCore
    private let rpc: RpcClient
    private let limits = recoveryLimits()

    init(core: WalletCore, rpc: RpcClient) {
        self.core = core
        self.rpc = rpc
    }

    /// Starts a fresh search, dropping earlier results and picks (`start()`).
    func start(on network: NetworkInfo) async {
        generation += 1
        candidates = []
        complete = false
        selected = []
        seen = []
        core.recoveryScanReset()
        status = "Searching every account type. This can take a minute or two."
        await scan(on: network, manual: nil)
    }

    /// The write was not made: another is running, or the search restarted under it.
    struct RestoreInterrupted: Error {}

    private static let paused = "Account search paused. Check the network and retry."

    /// Runs a fresh search, or with `manual` checks one index, as the driver's one task. It starts
    /// only once the scan before it (this driver's, or `after`, a replaced driver's) has stopped, so
    /// two scans never share the core's scan state and its request ids.
    func run(on network: NetworkInfo, manual: UInt32? = nil, after replaced: Task<Void, Never>? = nil) {
        let previous = work
        previous?.cancel()
        work = Task { [weak self] in
            await replaced?.value
            await previous?.value
            guard let self, !Task.isCancelled else { return }
            if let manual {
                await scan(on: network, manual: manual)
            } else {
                await start(on: network)
            }
        }
    }

    /// Stops the scan in flight (the screen went away, the app left the foreground, or the search
    /// is being replaced) and drops its rows and picks; the person retries to search again. Returns
    /// the stopped scan, for a replacement to wait on.
    @discardableResult
    func cancel() -> Task<Void, Never>? {
        generation += 1
        work?.cancel()
        scanning = false
        candidates = []
        selected = []
        seen = []
        complete = false
        failed = true
        status = Self.paused
        return work
    }

    /// Whether a scan of generation `active` may still touch the core's scan state.
    private func live(_ active: Int) -> Bool {
        active == generation && !Task.isCancelled
    }

    /// Runs the default scan to completion, or checks one manual index.
    func scan(on network: NetworkInfo, manual: UInt32?) async {
        guard !scanning else { return }
        scanning = true
        failed = false
        let active = generation
        let walletCore = core, client = rpc, id = network.network
        defer { if active == generation { scanning = false } }
        do {
            repeat {
                // Checked before every core call: a stopped scan's replies must never be handed to
                // the core, whose reset scan reuses the same request ids.
                guard live(active) else { return }
                var step = try await Task.detached {
                    try walletCore.recoveryScanNext(network: id, manualIndex: manual)
                }.value
                while !step.requests.isEmpty {
                    let responses = try await client.send(step.requests, on: network)
                    guard live(active) else { return }
                    step = try await Task.detached { try walletCore.recoveryScanSubmit(responses: responses) }.value
                }
                guard live(active) else { return }
                apply(step)
            } while manual == nil && !complete
        } catch {
            guard live(active) else { return }
            failed = true
            status = Self.paused
        }
    }

    private func apply(_ step: RecoveryScanStep) {
        for candidate in step.candidates where !seen.contains(candidate.key) {
            if candidate.autoSelect { _ = trySelect(candidate.key) }
            seen.insert(candidate.key)
        }
        candidates = step.candidates
        complete = step.complete
        status = step.status
    }

    private func trySelect(_ key: String) -> Bool {
        if selected.contains(key) { return true }
        guard selected.count < Int(limits.maxSelections) else { return false }
        selected.insert(key)
        return true
    }

    /// Checks or unchecks one row; false when the 40-account bound refuses it.
    func toggle(_ candidate: RecoveryCandidate) -> Bool {
        if selected.contains(candidate.key) {
            selected.remove(candidate.key)
            return true
        }
        return candidate.selectable && trySelect(candidate.key)
    }

    /// The bound note the extension appends to the status once 40 are picked and more wait.
    var selectionNote: String {
        guard selected.count >= Int(limits.maxSelections) else { return "" }
        let waiting = candidates.contains { ($0.deployed || $0.funded) && !selected.contains($0.key) }
        guard waiting else { return "" }
        return " At most \(limits.maxSelections) accounts can be restored at once."
            + " Uncheck one to choose another."
    }

    /// The picked rows as restore coordinates; the class travels with every non-OZ pick, and the
    /// ladder with every pick, so the core re-derives on the ladder the row was found on.
    var selections: [RecoverySelection] {
        candidates.filter { selected.contains($0.key) }.map { candidate in
            RecoverySelection(
                family: candidate.family,
                accountIndex: candidate.accountIndex,
                classHash: candidate.family == .openZeppelin ? nil : candidate.classHash,
                ladder: candidate.ladder
            )
        }
    }

    /// Commits the picks in one vault write; returns how many were added. First run restores
    /// (`restoreRecoveredAccounts`, which ends recovery); `own` is "Find my other accounts" on an
    /// unlocked wallet (`importOwnAccounts`, which refuses while recovery is pending). Both make
    /// the first pick active.
    /// Throws `RestoreInterrupted` while another write runs.
    func restore(on network: NetworkInfo, own: Bool = false) async throws -> Int {
        guard !restoring else { throw RestoreInterrupted() }
        restoring = true
        defer { restoring = false }
        let walletCore = core, picks = selections, id = network.network
        let restored = try await Task.detached {
            own
                ? try walletCore.importOwnAccounts(network: id, selections: picks)
                : try walletCore.restoreRecoveredAccounts(network: id, selections: picks)
        }.value
        return restored.count
    }

    /// A write's failure in the reader's words: the core's refusal through `FriendlyError`,
    /// anything else as `context`.
    static func failure(_ error: Error, context: String) -> String {
        guard case let .InvalidInput(reason) = error as? CoreError else { return context }
        return FriendlyError.message(reason, context: context)
    }
}
