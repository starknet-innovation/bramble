import BrambleCore
import Foundation
import Observation

/// A shared account's private balances (`multisig-strk20-key-ui.ts`): whether this wallet holds
/// the multisig's viewing key, Create, Share and Drop, and the balances read with the key. The key
/// stays in the core: Swift sees only its status (`multisigStrk20KeyStatus`), and every call that
/// uses it takes a fresh authority read the core pinned to this unlock (`multisigStrk20AuthorityRead`).
/// Receiving a co-owner's key is the coordination sync's job; the view calls `load()` after one.
/// See mobile/docs/multisig-privacy.md §12.
@MainActor
@Observable
final class MultisigStrk20Key {
    enum Phase: Equatable {
        case loading
        /// The status could not be read (the extension's `loadFailed` alert).
        case failed
        case ready(MultisigStrk20KeyStatus)
    }

    enum Control: Equatable { case create, share, drop }

    private(set) var phase = Phase.loading
    /// The control whose work is in flight.
    private(set) var busy: Control?
    /// The last action's line: a refusal (`failed`), or what a share or drop did.
    private(set) var result: String?
    private(set) var failed = false
    /// Drop asks once: the first tap arms it and says what it does, the second forgets the key.
    private(set) var dropArmed = false
    /// The balances the key reads; a shared account's own reading, apart from the active account's.
    let balances = PrivacyModel()
    /// Register, Deposit and the CallSet cards, over the same core and transports.
    let actions: MultisigStrk20Actions

    @ObservationIgnored private let core: WalletCore
    @ObservationIgnored private let network: NetworkInfo
    @ObservationIgnored private let multisigId: String
    @ObservationIgnored private let rpc: RpcTransport
    @ObservationIgnored private let relays: RelayTransport
    @ObservationIgnored private let privacy: (privacy: PrivacyTransport, rpc: RpcTransport)
    @ObservationIgnored private let preferences: () -> TokenPreferences
    @ObservationIgnored private let persist: () -> Void
    /// Hands a share's publish to the store's lock-cancel (`CoordinationStore.publishTask`), nil
    /// once it ends, as an intent's share: a lock then closes its relay sockets.
    @ObservationIgnored private let publishing: (Task<NostrShareOutcome, Error>?) -> Void
    /// The running control's work, reload included (awaited by tests).
    @ObservationIgnored private(set) var task: Task<Void, Never>?

    init(
        core: WalletCore,
        network: NetworkInfo,
        multisigId: String,
        rpc: RpcTransport,
        relays: RelayTransport,
        privacy: (privacy: PrivacyTransport, rpc: RpcTransport),
        preferences: @escaping () -> TokenPreferences,
        persist: @escaping () -> Void,
        signers: @escaping () -> [String] = { [] },
        publishing: @escaping (Task<NostrShareOutcome, Error>?) -> Void
    ) {
        self.core = core
        self.network = network
        self.multisigId = multisigId
        self.rpc = rpc
        self.relays = relays
        self.privacy = privacy
        self.preferences = preferences
        self.persist = persist
        self.publishing = publishing
        actions = MultisigStrk20Actions(
            core: core,
            network: network,
            multisigId: multisigId,
            rpc: rpc,
            relays: relays,
            privacy: privacy,
            signers: signers,
            preferences: preferences,
            publishing: publishing
        )
    }

    /// Whether this build offers the key's writes (Create, Share): registration's capability, as
    /// the key exists only to register and read (`PrivacyWrites`, the DEBUG switch included).
    static var canWrite: Bool { PrivacyWrites.capabilities.canRegister }

    /// Whether the section shows: a network with a pool, then either a build that can create the
    /// key or a key (or conflict) this wallet already has. Hidden while the status is unknown in a
    /// build that cannot write, so a release build never shows an empty section.
    static func shows(_ phase: Phase, network: NetworkId, canWrite: Bool) -> Bool {
        guard privacyConfigured(network: network) else { return false }
        if case .ready(let status) = phase, status != .absent { return true }
        return canWrite
    }

    /// The extension's `apply`: Create while absent, Share once held (the core refuses a conflict's),
    /// Drop whenever this wallet has a key or a conflict mark. Create and Share need `canWrite`.
    static func controls(_ status: MultisigStrk20KeyStatus, canWrite: Bool) -> [Control] {
        switch status {
        case .absent:
            canWrite ? [.create] : []

        case .held:
            canWrite ? [.share, .drop] : [.drop]

        case .conflict:
            [.drop]
        }
    }

    /// The status line under the note: the drop prompt while armed, else what the key state says.
    static func line(_ status: MultisigStrk20KeyStatus, dropArmed: Bool) -> String? {
        if dropArmed { return MultisigSetupCopy.strk20DropPrompt }
        switch status {
        case .absent:
            return nil

        case .held:
            return MultisigSetupCopy.strk20Held

        case .conflict:
            return MultisigSetupCopy.syncKeyConflict
        }
    }

    /// Reads the key status, then the balances when the key is held. Run on open and after a sync.
    func load() async {
        let walletCore = core, id = multisigId
        guard let status = try? await Self.detached({ try walletCore.multisigStrk20KeyStatus(multisigId: id) }) else {
            phase = .failed
            balances.reset()
            return
        }
        phase = .ready(status)
        guard status == .held else {
            balances.reset()
            return
        }
        await actions.loadCards()
        // A failed authority read fails the balance read, which offers Try again.
        let read = try? await authority()
        let tokens = preferences()
        let finished = await balances.refresh(
            core: walletCore,
            network: network,
            accountId: id,
            preferences: tokens,
            rpc: privacy.rpc,
            transports: privacy
        ) {
            guard let read else { throw CoordinationStore.Refusal(message: CoordinationStore.authorityUnverified) }
            return try walletCore.prepareMultisigPrivacyRead(multisigId: id, read: read, preferences: tokens)
        }
        // A finished read may have tracked a privately held curated token: save it.
        if finished { persist() }
    }

    /// Creates the key under a fresh authority read; the status line then says it is held.
    func create() {
        run(.create) { model in
            let read = try await model.authority()
            let walletCore = model.core, id = model.multisigId
            _ = try await Self.detached { try walletCore.createMultisigStrk20Key(multisigId: id, read: read) }
            return nil
        }
    }

    /// Gift-wraps the key for every saved co-signer and publishes the wraps (`NostrPublishPlan`),
    /// as an intent's share. The success copy is the intent share's, as the extension's.
    func share() {
        run(.share) { model in
            let read = try await model.authority()
            let walletCore = model.core, id = model.multisigId, transport = model.relays
            let now = UInt64(Date().timeIntervalSince1970)
            let publish = Task.detached(priority: .userInitiated) { () async throws -> NostrShareOutcome in
                let plan = try walletCore.shareMultisigStrk20Key(multisigId: id, read: read, now: now)
                await transport.publish(plan, policy: try walletCore.relayPolicy())
                try Task.checkCancellation()
                return try plan.outcome()
            }
            model.publishing(publish)
            defer { model.publishing(nil) }
            return try MultisigTxText.shareResult(try await publish.value)
        }
    }

    /// The first tap arms Drop and shows its prompt; the second forgets this wallet's key.
    func drop() {
        guard dropArmed else {
            // The prompt replaces the last action's line, as the extension's one status line.
            dropArmed = true
            result = nil
            return
        }
        run(.drop) { model in
            let walletCore = model.core, id = model.multisigId
            try await Self.detached { try walletCore.forgetMultisigStrk20Key(multisigId: id) }
            return MultisigSetupCopy.strk20Forgot
        }
    }

    /// Cancels any work in flight (the view left, or the wallet locked) and closes a balance read.
    func cancel() {
        task?.cancel()
        task = nil
        busy = nil
        balances.reset()
        actions.cancel()
    }

    /// Runs one control's work, then reloads; a refusal reads through `describeRefusal`.
    private func run(_ control: Control, _ body: @escaping @MainActor (MultisigStrk20Key) async throws -> String?) {
        guard busy == nil else { return }
        busy = control
        if control != .drop { dropArmed = false }
        task = Task { [weak self] in
            guard let self else { return }
            do {
                let line = try await body(self)
                guard !Task.isCancelled else { return }
                result = line
                failed = false
            } catch {
                guard !Task.isCancelled else { return }
                result = describeRefusal(error)
                failed = true
            }
            dropArmed = false
            busy = nil
            await load()
        }
    }

    /// A fresh authority read of the multisig, pinned by the core to this unlock, over each
    /// endpoint until one answers. No endpoint answering is the extension's unverified refusal;
    /// any other status goes to the core, which refuses it with its own reason.
    private func authority() async throws -> MultisigAuthorityRead {
        try await Self.authority(core: core, multisigId: multisigId, network: network, rpc: rpc)
    }

    /// `authority()` for any model of this multisig (the private actions' too).
    static func authority(
        core walletCore: WalletCore,
        multisigId id: String,
        network info: NetworkInfo,
        rpc transport: RpcTransport
    ) async throws -> MultisigAuthorityRead {
        let read = try await detached {
            try await ChainReads.multisig(on: info, via: transport) {
                try walletCore.multisigStrk20AuthorityRead(multisigId: id)
            } status: { $0.status() }
        }
        if [.networkUnavailable, nil].contains(read.status()) {
            throw CoordinationStore.Refusal(message: CoordinationStore.authorityUnverified)
        }
        return read
    }

    static func detached<T: Sendable>(_ body: @escaping @Sendable () async throws -> T) async throws -> T {
        try await Task.detached(priority: .userInitiated, operation: body).value
    }
}

extension CoordinationStore {
    /// The private-balance section's model for the shared account `id`, over this launch's chain,
    /// relay and privacy transports (stubs and fixtures in a DEBUG test launch).
    func strk20Key(_ id: String) -> MultisigStrk20Key {
        let wallet = wallet
        return MultisigStrk20Key(
            core: core,
            network: wallet.networkInfo,
            multisigId: id,
            rpc: rpc,
            relays: relays,
            privacy: PrivacyTransports.launch(rpc: wallet.rpc.transport),
            preferences: { wallet.portfolio.preferences },
            persist: { wallet.portfolio.persist() },
            signers: { [weak self] in self?.multisigs.first { $0.id == id }?.localSignerAccountIds ?? [] },
            publishing: { [weak self] task in self?.publishTask = task }
        )
    }
}
