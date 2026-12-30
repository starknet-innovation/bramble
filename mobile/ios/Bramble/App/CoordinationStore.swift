import BrambleCore
import Foundation
import Observation

/// UI state for the wallet card, contacts, shared accounts, and Nostr coordination. Every value
/// held here is public: the core keeps the coordination private key, the phrase, gift-wrap
/// plaintext, and raw relay events, and returns counts. Locking cancels any sync and clears state.
@MainActor
@Observable
final class CoordinationStore {
    @ObservationIgnored unowned let wallet: WalletStore
    @ObservationIgnored private var syncTask: Task<CoordinationSyncOutcome, Error>?
    /// A publish in flight (`share`); a lock cancels it, closing its sockets.
    @ObservationIgnored var publishTask: Task<NostrShareOutcome, Error>?
    /// Bumped on lock; a core call that finishes after it must not write public state back.
    @ObservationIgnored private var generation = 0
    /// Shared accounts with a silent refresh in flight (`refreshShared`).
    @ObservationIgnored private var refreshing: Set<String> = []

    /// The coordination public key, once derived.
    private(set) var nostrKey: String?
    /// Derivation failed: Receive hides the card and says coordination is unavailable.
    private(set) var nostrUnavailable = false
    private(set) var contacts: [Contact] = []
    private(set) var multisigs: [MultisigRecord] = []
    private(set) var relayPolicy: RelayPolicy?
    /// Open (collecting, ready or stale) signing intents by multisig id, for the list rows.
    private(set) var openIntents: [String: Int] = [:]

    init(wallet: WalletStore) {
        self.wallet = wallet
    }

    var core: WalletCore { wallet.core }

    var rpc: RpcTransport {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "BrambleStubNetwork"), let key = wallet.records.first?.publicKey,
           let guid = try? argentSignerGuid(publicKey: key) {
            return StubRpcTransport(chainId: wallet.networkInfo.chainId, signerGuid: guid)
        }
        #endif
        return RpcTransports.launch
    }

    var relays: RelayTransport {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "BrambleStubRelay") {
            let events = ProcessInfo.processInfo.environment["BRAMBLE_STUB_RELAY_EVENTS"]
                .flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String] } ?? []
            return StubRelayTransport(events: events)
        }
        #endif
        return WebSocketRelayTransport()
    }

    func work<T: Sendable>(_ body: @escaping @Sendable () throws -> T) async throws -> T {
        try await Task.detached(priority: .userInitiated, operation: body).value
    }

    /// Called when the wallet locks: sockets close and nothing public lingers in memory.
    func reset() {
        generation &+= 1
        syncTask?.cancel()
        syncTask = nil
        publishTask?.cancel()
        publishTask = nil
        nostrKey = nil
        nostrUnavailable = false
        contacts = []
        multisigs = []
        relayPolicy = nil
        openIntents = [:]
    }

    func loadNostrKey() async {
        guard nostrKey == nil else { return }
        let walletCore = core, started = generation
        do {
            let key = try await work { try walletCore.nostrPublicKey() }
            guard started == generation else { return }
            nostrKey = key
            nostrUnavailable = false
        } catch {
            guard started == generation else { return }
            nostrUnavailable = true
        }
    }

    /// Reloads contacts, shared accounts, and the relay choice for the active network.
    func refresh() async {
        let walletCore = core, network = wallet.network, started = generation
        let nextContacts = (try? await work { try walletCore.contacts(network: network) }) ?? []
        let nextMultisigs = (try? await work { try walletCore.multisigs(network: network) }) ?? []
        let nextPolicy = try? await work { try walletCore.relayPolicy() }
        var nextOpen: [String: Int] = [:]
        // Stored intents only: settling reads the chain, and only moves Submitted to a closed state.
        for record in nextMultisigs {
            nextOpen[record.id] = await storedIntents(of: record.id).filter(isOpen).count
        }
        guard started == generation else { return }
        contacts = nextContacts
        multisigs = nextMultisigs
        relayPolicy = nextPolicy
        openIntents = nextOpen
    }

    func saveContact(label: String, address: String, publicKeyX: String?, nostrPublicKey: String?) async throws {
        let walletCore = core, network = wallet.network
        _ = try await work {
            try walletCore.saveContact(
                network: network,
                label: label,
                address: address,
                publicKeyX: publicKeyX,
                nostrPublicKey: nostrPublicKey
            )
        }
        await refresh()
    }

    func removeContact(_ id: String) async throws {
        let walletCore = core
        try await work { try walletCore.removeContact(id: id) }
        await refresh()
    }

    /// Reads the address's authority from Starknet and saves it, as the extension's `addMultisig`.
    /// Returns the status-line copy; throws `Refusal` with the extension's error copy.
    func addShared(address raw: String) async throws -> String {
        let address = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let network = wallet.networkInfo, transport = rpc, walletCore = core
        let read: MultisigAuthorityRead
        do {
            read = try await ChainReads.authority(of: address, on: network, via: transport)
        } catch {
            throw Refusal(message: "Enter a valid non-zero Starknet account address.")
        }
        switch read.status() {
        case .available, .undeployed:
            break

        case .invalidConfig:
            throw Refusal(message: "This Argent multisig returned an invalid signer configuration")

        case .unsupportedClass:
            throw Refusal(message: "This address is not the pinned Argent Multisig 0.2 account")

        case .networkUnavailable, nil:
            throw Refusal(message: Self.authorityUnverified)
        }
        let record = try await work { try walletCore.addMultisig(read: read, signers: nil) }
        await refresh()
        if read.status() == .undeployed { return "Undeployed multisig added · complete setup to deploy" }
        let matched = record.localSignerAccountIds.count
        guard matched != 0 else { return "Multisig synced · watch-only" }
        return "Multisig synced · \(matched) wallet signer\(matched == 1 ? "" : "s") found"
    }

    /// `deployer` is the account record id that signs and pays for deployment.
    func saveSetup(
        name: String,
        signerKeys: [String],
        threshold: UInt32,
        salt: String,
        deployer: String
    ) async throws -> MultisigRecord {
        let walletCore = core, network = wallet.network
        let config = ArgentMultisigConfig(threshold: threshold, signerPublicKeys: signerKeys)
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let record = try await work {
            // Trimmed, a blank one sent as none, as the extension's form: the core refuses untrimmed.
            try walletCore.saveMultisigSetup(
                network: network,
                name: trimmed.isEmpty ? nil : trimmed,
                config: config,
                salt: salt,
                deployerAccountId: deployer
            )
        }
        await refresh()
        return record
    }

    /// Removes a shared account. Without `confirmed` the core refuses with
    /// `MultisigRemovalUnconfirmed` when that would lose an undeployed setup or stored history; it
    /// refuses a pending operation either way.
    func removeShared(_ id: String, confirmed: Bool) async throws {
        let walletCore = core
        try await work { try walletCore.removeMultisig(id: id, confirmHistoryRemoval: confirmed) }
        wallet.refreshPageAccounts()
        await refresh()
    }

    /// `wallet.renameMultisig`: trims `name` and sends a blank one as none (which clears it), as the
    /// extension's form does; the core refuses an untrimmed or over-long name, or an unknown id.
    /// Returns the toast copy.
    func renameShared(_ id: String, name: String) async throws -> String {
        let walletCore = core
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let next = trimmed.isEmpty ? nil : trimmed
        _ = try await work { try walletCore.renameMultisig(multisigId: id, name: next) }
        await refresh()
        return next == nil ? "Name cleared" : "Name saved"
    }

    /// The extension's silent `refreshMultisig` when a shared account opens: a fresh authority read,
    /// the read that settles its stale signed intents, then the core's reconcile. Every failure is
    /// swallowed, and the core changes nothing unless a node answered, so an unreachable chain never
    /// downgrades the stored view. One refresh per account at a time.
    func refreshShared(_ id: String) async {
        guard let record = multisigs.first(where: { $0.id == id }), refreshing.insert(id).inserted else { return }
        defer { refreshing.remove(id) }
        let walletCore = core, network = wallet.networkInfo, transport = rpc
        let started = generation, now = nowMs
        let task = Task.detached(priority: .utility) {
            let authority = try await ChainReads.authority(of: record.address, on: network, via: transport)
            // Best effort: without it the stale intents wait for the next action, as in the core.
            let stale = try? walletCore.multisigRefreshRead(multisigId: id, nowMs: now)
            if let stale {
                _ = try await ChainReads.multisig(on: network, via: transport) { stale } status: { $0.status() }
            }
            _ = try walletCore.refreshMultisig(read: authority, signers: nil, stale: stale)
        }
        guard (try? await task.value) != nil, started == generation else { return }
        await refresh()
    }

    func classDeclared() async -> ClassDeclaration {
        await ChainReads.classDeclared(on: wallet.networkInfo, via: rpc)
    }

    /// Saves the custom relay (empty restores the defaults); returns the extension's toast copy.
    func setRelay(_ raw: String) async throws -> String {
        let walletCore = core, started = generation
        let saved = try await work { try walletCore.setNostrRelayUrl(raw: raw) }
        let nextPolicy = try? await work { try walletCore.relayPolicy() }
        if started == generation { relayPolicy = nextPolicy }
        return saved == nil ? "Coordination relay reset" : "Coordination relay saved"
    }

    /// One "Check for updates": the core plans, the transport moves frames, the core judges, then
    /// imports each trusted package against the fresh multisig read it asks for.
    func sync(_ multisigId: String) async throws -> CoordinationSyncOutcome {
        let walletCore = core, relayTransport = relays, chain = rpc
        let network = wallet.networkInfo, tokens = wallet.portfolio.preferences
        let now = UInt64(Date().timeIntervalSince1970)
        let task = Task.detached(priority: .userInitiated) { () throws -> CoordinationSyncOutcome in
            let plan = try walletCore.coordinationSyncBegin(multisigId: multisigId, now: now)
            let policy = try walletCore.relayPolicy()
            await relayTransport.sync(plan, policy: policy)
            try Task.checkCancellation()
            var step = try walletCore.coordinationSyncOpen(plan: plan, tokens: tokens)
            while true {
                switch step {
                case let .done(outcome):
                    return outcome

                case let .read(read):
                    // The core binds the import to this read, so every endpoint drives the same one.
                    _ = try await ChainReads.multisig(on: network, via: chain) { read } status: { $0.status() }
                    try Task.checkCancellation()
                    step = try walletCore.coordinationSyncImport(plan: plan, read: read)
                }
            }
        }
        syncTask = task
        defer { syncTask = nil }
        let outcome = try await task.value
        if outcome.imported > 0 { await refresh() }
        return outcome
    }

    /// "Share securely with co-signers" (`shareIntent`): the core gift-wraps the intent's package
    /// for every saved co-signer, this transport publishes the wraps, and the core counts what the
    /// relays accepted. Returns the extension's success copy; a share that reached only some
    /// co-signers throws `Refusal` with its retry copy, and the core's refusals propagate.
    func share(_ intent: MultisigIntent) async throws -> String {
        let walletCore = core, relayTransport = relays
        let now = UInt64(Date().timeIntervalSince1970)
        let task = Task.detached(priority: .userInitiated) { () throws -> NostrShareOutcome in
            let plan = try walletCore.shareMultisigIntent(intentId: intent.id, now: now)
            await relayTransport.publish(plan, policy: try walletCore.relayPolicy())
            try Task.checkCancellation()
            return try plan.outcome()
        }
        publishTask = task
        defer { publishTask = nil }
        return try MultisigTxText.shareResult(try await task.value)
    }

    /// STRK and ETH balances of a shared account, through the existing balance reader. Throws when
    /// no endpoint could read them.
    func balances(of address: String) async throws -> [String: String] {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "BrambleStubNetwork") {
            return Dictionary(uniqueKeysWithValues: wallet.networkInfo.tokens.map { ($0.symbol, "0") })
        }
        #endif
        return try await wallet.rpc.balances(of: address, on: wallet.networkInfo)
    }

    /// The extension's copy when no endpoint could read the multisig's authority.
    static let authorityUnverified =
        "Argent multisig authority could not be verified. Check the network and retry"

    /// A refusal carrying the extension's user-facing copy.
    struct Refusal: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }
}
