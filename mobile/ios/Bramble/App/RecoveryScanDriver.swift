import BrambleCore
import Observation

/// Runs "Find your accounts" (`recovery-account-ui.ts`) over the core's sans-IO scan: asks the
/// core for bodies, moves them through a transport, hands the answers back, and keeps the user's
/// picks. The core derives every address and judges every answer; this type holds no secret.
///
/// **Addresses (A15b/c; key custody).** A pick carries `(family, index, class, ladder)` and, only
/// for a row the core found by its pasted address, that address: `selection(for:)` is the one
/// place a selection is built, and only a `byAddress` row from `AddressLookup.submit` in this
/// driver's current generation is in `found`. Scan rows never carry one. Before a write with
/// address picks, `restore` runs each lookup again and stops at the first refusal; the core then
/// accepts an address only against that fresh proof of the same network, family, class and
/// coordinate. A lookup's witness bodies go only to `witnessRpcUrl()` and its primary bodies only
/// to `primaryRpcUrls()`. Addresses and replies are never logged.
@MainActor
@Observable
final class RecoveryScanDriver {
    /// The scan's rows, in the core's order.
    private var scanned: [RecoveryCandidate] = []
    /// Rows found by a pasted address in this generation, in the order they were found.
    private(set) var found: [RecoveryCandidate] = []
    private(set) var status = "Ready to search."
    private(set) var complete = false
    private(set) var scanning = false
    /// True while a pasted address is being looked up; one lookup at a time.
    private(set) var finding = false
    /// True while picks are re-proved and written; the scan controls and the finder wait.
    private(set) var restoring = false
    private(set) var failed = false
    private(set) var selected: Set<String> = []
    private var seen: Set<String> = []
    /// Bumped by every restart and cancel; a result from an older generation is dropped.
    private(set) var generation = 0
    /// The scan the driver runs (`run`), so `cancel` can stop it and a new one can wait for it.
    private var work: Task<Void, Never>?
    private let core: WalletCore
    private let rpc: RpcClient
    private let limits = recoveryLimits()

    init(core: WalletCore, rpc: RpcClient) {
        self.core = core
        self.rpc = rpc
    }

    /// The scan's rows, then each row found by address that the scan does not already list.
    var candidates: [RecoveryCandidate] {
        let listed = Set(scanned.map(\.address))
        return scanned + found.filter { !listed.contains($0.address) }
    }

    /// Starts a fresh search, dropping earlier results, rows found by address and picks
    /// (`start()`); the core's reset drops its scan and every address proof.
    func start(on network: NetworkInfo) async {
        generation += 1
        scanned = []
        found = []
        finding = false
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
    /// How many picks by address are proved again at once before a write.
    private static let reproofs = 4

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
        finding = false
        scanned = []
        found = []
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
        scanned = step.candidates
        complete = step.complete
        status = step.status
        keepVisiblePicks()
    }

    /// Keeps `selected` to rows the screen shows: a found row the scan now lists is hidden, so its
    /// pick moves to the scan's row for that address and never holds one of the 40 places unseen.
    private func keepVisiblePicks() {
        let shown = candidates
        let keys = Set(shown.map(\.key))
        for key in selected where !keys.contains(key) {
            selected.remove(key)
            guard let hidden = found.first(where: { $0.key == key }),
                  let row = shown.first(where: { $0.address == hidden.address }),
                  row.selectable else { continue }
            _ = trySelect(row.key)
        }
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

    /// The picked rows as restore input, each built by `selection(for:)`.
    var selections: [RecoverySelection] {
        candidates.filter { selected.contains($0.key) }.map(Self.selection(for:))
    }

    /// The one place a selection is built. The class travels with every non-OZ pick and the
    /// ladder with every pick, so the core re-derives on the ladder the row was found on; the
    /// address travels only with a row the core found by its pasted address.
    nonisolated static func selection(for candidate: RecoveryCandidate) -> RecoverySelection {
        RecoverySelection(
            family: candidate.family,
            accountIndex: candidate.accountIndex,
            classHash: candidate.family == .openZeppelin ? nil : candidate.classHash,
            ladder: candidate.ladder,
            address: candidate.byAddress ? candidate.address : nil
        )
    }

    /// Commits the picks in one vault write; returns how many were added. First run restores
    /// (`restoreRecoveredAccounts`, which ends recovery); `own` is "Find my other accounts" on an
    /// unlocked wallet (`importOwnAccounts`, which refuses while recovery is pending). Both make
    /// the first pick active. Every pick by address is looked up again first; the first refusal
    /// is thrown and nothing is written. A refused write is never retried.
    /// Throws `RestoreInterrupted` while another write runs or once the search restarts under it.
    func restore(on network: NetworkInfo, own: Bool = false) async throws -> Int {
        guard !restoring else { throw RestoreInterrupted() }
        restoring = true
        defer { restoring = false }
        let walletCore = core, client = rpc, id = network.network, picks = selections, active = generation
        let addresses = picks.compactMap(\.address)
        // At most `reproofs` lookups at once (each is two sends of its own).
        for start in stride(from: 0, to: addresses.count, by: Self.reproofs) {
            let batch = addresses[start ..< min(start + Self.reproofs, addresses.count)]
            try await withThrowingTaskGroup(of: RecoveryCandidate.self) { group in
                for address in batch {
                    group.addTask { try await Self.lookup(address, core: walletCore, rpc: client, on: network) }
                }
                try await group.waitForAll()
            }
        }
        // A restart or cancel while re-proving: these picks are no longer the screen's.
        guard active == generation else { throw RestoreInterrupted() }
        let restored = try await Task.detached {
            own
                ? try walletCore.importOwnAccounts(network: id, selections: picks)
                : try walletCore.restoreRecoveredAccounts(network: id, selections: picks)
        }.value
        return restored.count
    }

    /// "Can't find it? Paste the account address": looks `text` up and lists the account it finds
    /// in its family, picked unless it is already in the wallet or the 40-pick bound is reached.
    /// Returns the line to show under the finder; empty when the lookup was refused to start or its
    /// answer arrived after a restart.
    func find(_ text: String, on network: NetworkInfo) async -> String {
        guard !scanning, !finding, !restoring else { return "" }
        finding = true
        let active = generation
        defer { if active == generation { finding = false } }
        do {
            let address = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let candidate = try await Self.lookup(address, core: core, rpc: rpc, on: network)
            guard active == generation else { return "" }
            return add(candidate)
        } catch {
            guard active == generation else { return "" }
            return Self.finderLine(error, network: network.name)
        }
    }

    private func add(_ candidate: RecoveryCandidate) -> String {
        if !found.contains(where: { $0.key == candidate.key }) { found.append(candidate) }
        // The row shown for this address: the scan's own when it already lists it.
        let row = candidates.first { $0.address == candidate.address } ?? candidate
        if candidate.alreadyAdded || row.alreadyAdded { return "\(candidate.title) is already in this wallet." }
        if row.selectable { _ = trySelect(row.key) }
        return "Found \(candidate.title)."
    }

    /// One lookup, round by round: primary bodies through `primaryRpcUrls()` (with the endpoint
    /// fallback), witness bodies to `witnessRpcUrl()` alone, both at once. A send that fails
    /// answers no replies, which the core judges unreadable.
    nonisolated private static func lookup(
        _ address: String,
        core: WalletCore,
        rpc: RpcClient,
        on network: NetworkInfo
    ) async throws -> RecoveryCandidate {
        let lookup = try await Task.detached {
            try AddressLookup(wallet: core, network: network.network, address: address)
        }.value
        var primary = network, witness = network
        primary.rpcUrls = lookup.primaryRpcUrls()
        witness.rpcUrls = [lookup.witnessRpcUrl()]
        while true {
            let round = lookup.requests()
            async let primaryReplies = replies(round.primary, rpc: rpc, on: primary)
            async let witnessReplies = replies(round.witness, rpc: rpc, on: witness)
            let (fromPrimary, fromWitness) = await (primaryReplies, witnessReplies)
            if let candidate = try await Task.detached(operation: {
                try lookup.submit(primary: fromPrimary, witness: fromWitness)
            }).value {
                return candidate
            }
            if fromPrimary.isEmpty, fromWitness.isEmpty {
                throw CoreError.InvalidInput(reason: "account lookup unavailable")
            }
        }
    }

    nonisolated private static func replies(
        _ requests: [RpcRequest],
        rpc: RpcClient,
        on network: NetworkInfo
    ) async -> [RpcResponse] {
        guard !requests.isEmpty else { return [] }
        return (try? await rpc.send(requests, on: network)) ?? []
    }

    /// A lookup's refusal under the finder (`recovery-address-ui.ts`): not deployed names the
    /// network searched; the rest through `FriendlyError`.
    static func finderLine(_ error: Error, network: String) -> String {
        let fallback = "Couldn't check this account. Try again."
        guard case let .InvalidInput(reason) = error as? CoreError else { return fallback }
        if reason == "no account at this address on this network" {
            return "No account found at this address on \(network). Check the address and network."
        }
        return FriendlyError.message(reason, context: fallback)
    }

    /// A write's failure in the reader's words: the core's refusal through `FriendlyError`,
    /// anything else as `context`.
    static func failure(_ error: Error, context: String) -> String {
        guard case let .InvalidInput(reason) = error as? CoreError else { return context }
        return FriendlyError.message(reason, context: context)
    }
}
