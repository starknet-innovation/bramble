import BrambleCore
import Foundation
import Observation

/// A shared account's private actions (`multisig-strk20-key-ui.ts`): Register and Deposit, and the
/// CallSet cards co-owners Sign and Share. Two rounds, as the core runs them
/// (wallet-core `privacy/callsets_tests.rs`, `multisig_registration_callset_collects_two_signers_after_restart`):
///
/// 1. `prepareMultisigStrk20Registration` / `…Shield` is relayed to `held`: the CallSet authorization,
///    stored by the core. This wallet signs it at once (`signMultisigStrk20Callset`), as the extension's
///    `collectFragment` does; co-owners get it from the card's Share and sign it from theirs.
/// 2. With the threshold met, `resumeMultisigStrk20Callset` is relayed to `callSetProved` (the proof
///    stays in the core, on this device), `proposeMultisigStrk20Account` freezes the proof-bearing
///    intent, and the person lands on its card. Only this device can submit it (the core refuses
///    elsewhere). A threshold of one runs both rounds in one tap.
///
/// The shared viewing key and the proof bytes never reach Swift. See mobile/docs/privacy-writes.md §12.
@MainActor
@Observable
final class MultisigStrk20Actions {
    enum Busy: Hashable {
        case register
        case deposit
        case card(String)
    }

    /// The CallSet cards (`multisigStrk20Callsets`), refreshed after each action and on load.
    private(set) var cards: [Strk20CallSetReview] = []
    /// The kinds with a live proof-bearing intent stored here (`proposedKinds`), so a proved
    /// request is not proposed twice.
    private(set) var proposed: Set<Strk20CallSetKind> = []
    private(set) var busy: Busy?
    /// The last action's line: what it did, or a refusal (`failed`).
    private(set) var result: String?
    private(set) var failed = false
    /// Opens a proposed intent's card (the screen's navigation).
    @ObservationIgnored var onProposed: (String) -> Void = { _ in /* No screen to open. */ }
    /// The running action (awaited by tests).
    @ObservationIgnored private(set) var task: Task<Void, Never>?

    @ObservationIgnored private let core: WalletCore
    @ObservationIgnored private let network: NetworkInfo
    @ObservationIgnored private let multisigId: String
    @ObservationIgnored private let rpc: RpcTransport
    @ObservationIgnored private let relays: RelayTransport
    @ObservationIgnored private let privacy: (privacy: PrivacyTransport, rpc: RpcTransport)
    /// This wallet's vault records among the multisig's signers.
    @ObservationIgnored private let signers: () -> [String]
    @ObservationIgnored private let publishing: (Task<NostrShareOutcome, Error>?) -> Void

    init(
        core: WalletCore,
        network: NetworkInfo,
        multisigId: String,
        rpc: RpcTransport,
        relays: RelayTransport,
        privacy: (privacy: PrivacyTransport, rpc: RpcTransport),
        signers: @escaping () -> [String],
        publishing: @escaping (Task<NostrShareOutcome, Error>?) -> Void
    ) {
        self.core = core
        self.network = network
        self.multisigId = multisigId
        self.rpc = rpc
        self.relays = relays
        self.privacy = privacy
        self.signers = signers
        self.publishing = publishing
    }

    /// The extension's action row while the key is held: Register before the multisig is registered
    /// (`canRegister`), Deposit once it is (`canShield`); nothing while the reading is unsettled, and
    /// neither while an unsubmitted request of its kind is listed (the core has no way to discard
    /// one, and a second would race it for the same nonce).
    static func entries(
        _ reading: PrivacyReading,
        capabilities: PrivacyCapabilities,
        cards: [Strk20CallSetReview] = []
    ) -> [Busy] {
        let open = Set(cards.filter { !$0.submitted }.map(\.kind))
        switch reading {
        case .settled(registration: .unregistered):
            return capabilities.canRegister && !open.contains(.register) ? [.register] : []

        case .settled(registration: .registered):
            return capabilities.canShield && !open.contains(.deposit) ? [.deposit] : []

        default:
            return []
        }
    }

    /// "Continue" on a card: this wallet's own register or deposit, signed to its threshold and not
    /// submitted; before its proof it proves, after it proposes again, unless an intent of its kind
    /// is still live. A relayed send or unshield is not offered here.
    static func continues(_ card: Strk20CallSetReview, proposed: Set<Strk20CallSetKind> = []) -> Bool {
        card.preparedHere && !card.submitted && card.signed >= card.threshold
            && [.register, .deposit].contains(card.kind)
            && !(card.proofReady && proposed.contains(card.kind))
    }

    /// Whether this build offers a card's control (Continue, Sign, Share), a co-owner's card
    /// included: a register by `canRegister`, a deposit by `canShield`. A relayed send or unshield
    /// also signs a fee withdrawal this card does not show, so it is never offered here.
    static func writes(_ kind: Strk20CallSetKind, capabilities: PrivacyCapabilities) -> Bool {
        switch kind {
        case .register:
            capabilities.canRegister

        case .deposit:
            capabilities.canShield

        default:
            false
        }
    }

    /// The kinds of `intents` that are live proof-bearing intents: neither stale nor rejected.
    static func proposedKinds(_ intents: [MultisigIntent]) -> Set<Strk20CallSetKind> {
        // ponytail: matched on the core's summaries (`propose.rs`); a CallSet id on the intent would be exact.
        let kinds: [String: Strk20CallSetKind] = [
            "Register the multisig viewing key": .register, "Shield into the multisig": .deposit
        ]
        return Set(intents.filter { ![.stale, .rejected].contains($0.state) }.compactMap { kinds[$0.summary] })
    }

    func loadCards() async {
        let walletCore = core, id = multisigId
        guard let read = try? await authority() else { return }
        cards = (try? await MultisigStrk20Key.detached {
            try walletCore.multisigStrk20Callsets(multisigId: id, read: read)
        }) ?? []
        proposed = Self.proposedKinds((try? await MultisigStrk20Key.detached {
            try walletCore.multisigIntents(multisigId: id)
        }) ?? [])
    }

    func register() {
        run(.register) { model in
            let read = try await model.authority()
            let walletCore = model.core, id = model.multisigId
            return try await model.collect(MultisigStrk20Key.detached {
                try walletCore.prepareMultisigStrk20Registration(multisigId: id, read: read)
            })
        }
    }

    /// A self-shield of `amount` (token units) of `token` into this multisig's private balance.
    func deposit(token: String, amount: String) {
        run(.deposit) { model in
            let read = try await model.authority()
            let walletCore = model.core, id = model.multisigId
            return try await model.collect(MultisigStrk20Key.detached {
                try walletCore.prepareMultisigStrk20Shield(
                    multisigId: id, tokenAddress: token, amount: amount, read: read
                )
            })
        }
    }

    /// A card's Sign: this wallet's fragment of the reviewed digest.
    func sign(_ card: Strk20CallSetReview) {
        run(.card(card.id)) { model in
            let signed = try await model.signLocally(card.id)
            return signed.signed < signed.threshold
                ? MultisigSetupCopy.strk20SignedWaiting
                : MultisigSetupCopy.strk20Signed
        }
    }

    /// A card's Share: gift-wraps the authorization and its fragments for the saved co-signers,
    /// published as the key's share is, its publish held by the store's lock-cancel.
    func share(_ card: Strk20CallSetReview) {
        run(.card(card.id)) { model in
            let read = try await model.authority()
            let walletCore = model.core, transport = model.relays, id = card.id
            let now = UInt64(Date().timeIntervalSince1970)
            let publish = Task.detached(priority: .userInitiated) { () async throws -> NostrShareOutcome in
                let plan = try walletCore.shareMultisigStrk20Callset(id: id, read: read, now: now)
                await transport.publish(plan, policy: try walletCore.relayPolicy())
                try Task.checkCancellation()
                return try plan.outcome()
            }
            model.publishing(publish)
            defer { model.publishing(nil) }
            return try Self.shared(try await publish.value)
        }
    }

    /// A card's Continue: proves the signed request and freezes its intent, or, once proved,
    /// freezes it again (a failed or interrupted proposal; the core reads the stored proof).
    func resume(_ card: Strk20CallSetReview) {
        run(.card(card.id)) { model in
            card.proofReady ? try await model.propose(card.id) : try await model.prove(card.id)
        }
    }

    func cancel() {
        task?.cancel()
        task = nil
        busy = nil
    }

    /// The extension's CallSet share result: everyone reached, or how many of them.
    static func shared(_ outcome: NostrShareOutcome) throws -> String {
        guard outcome.recipients >= outcome.totalRecipients else {
            throw CoordinationStore.Refusal(message: MultisigTxText.fill(MultisigSetupCopy.strk20PartialShare, [
                "reached": "\(outcome.recipients)", "total": "\(outcome.totalRecipients)"
            ]))
        }
        return MultisigTxText.fill(MultisigSetupCopy.strk20SharedWith, ["count": "\(outcome.recipients)"])
    }

    /// Round one: relays a fresh preparation to its held CallSet and signs it here; proves at once
    /// when this signature meets the threshold.
    private func collect(_ session: Strk20CallSetPreparation) async throws -> String {
        guard case let .held(review) = try await driver().callSet(session) else { throw Strk20ProofError.Refused }
        let signed = try await signLocally(review.id)
        guard signed.signed >= signed.threshold else { return MultisigSetupCopy.strk20Waiting }
        return try await prove(signed.id)
    }

    /// Round two: the proof, then the proof-bearing intent, whose card opens.
    private func prove(_ id: String) async throws -> String {
        let read = try await authority()
        let walletCore = core
        let session = try await MultisigStrk20Key.detached {
            try walletCore.resumeMultisigStrk20Callset(id: id, read: read)
        }
        guard case let .callSetProved(proved, _) = try await driver().callSet(session) else {
            throw Strk20ProofError.Refused
        }
        return try await propose(proved)
    }

    /// The proof-bearing intent over the proof the core holds for `id`; its card opens.
    private func propose(_ id: String) async throws -> String {
        let read = try await authority()
        let walletCore = core
        let proposal = try await MultisigStrk20Key.detached {
            try walletCore.proposeMultisigStrk20Account(callsetId: id, read: read)
        }
        let step = try await MultisigTxDriver.run(proposal, network: network, transport: rpc)
        guard case let .proposed(intentId) = step else { throw MultisigTxError(step) }
        onProposed(intentId)
        return MultisigSetupCopy.strk20SignIt
    }

    /// Signs `id` with the first of this wallet's signers the core accepts (one that has not signed).
    private func signLocally(_ id: String) async throws -> Strk20CallSetReview {
        // ponytail: tries each local signer in turn; a per-card "who signed" from the core would pick directly.
        let read = try await authority()
        let walletCore = core
        // The extension's refusal when no local account signs for this multisig.
        var refusal: Error = CoordinationStore.Refusal(
            message: FriendlyError.message("selected account is not a current Argent multisig signer")
        )
        for signer in signers() {
            do {
                return try await MultisigStrk20Key.detached {
                    try walletCore.signMultisigStrk20Callset(id: id, signerAccountId: signer, read: read)
                }
            } catch {
                refusal = error
            }
        }
        throw refusal
    }

    private func driver() -> Strk20ProofDriver {
        Strk20ProofDriver(
            endpoint: RpcEndpoint(network: network, transport: privacy.rpc),
            network: network.network,
            privacy: privacy.privacy
        )
    }

    private func authority() async throws -> MultisigAuthorityRead {
        try await MultisigStrk20Key.authority(core: core, multisigId: multisigId, network: network, rpc: rpc)
    }

    /// Runs one action, then reloads the cards. A proof refusal reads the extension's copy
    /// (`Strk20Activation.raw`), else "Couldn't prepare this private action."; others `describeRefusal`.
    private func run(_ action: Busy, _ body: @escaping @MainActor (MultisigStrk20Actions) async throws -> String) {
        guard busy == nil else { return }
        busy = action
        task = Task { [weak self] in
            guard let self else { return }
            do {
                let line = try await body(self)
                guard !Task.isCancelled else { return }
                result = line
                failed = false
            } catch {
                guard !Task.isCancelled else { return }
                result = Self.describe(error)
                failed = true
            }
            busy = nil
            await loadCards()
        }
    }

    /// The line a failure earns. A core reason goes through `FriendlyError`; one it has no
    /// sentence for (it would come back as written) reads "Couldn't prepare this private action."
    static func describe(_ error: Error) -> String {
        if let refusal = error as? CoordinationStore.Refusal { return refusal.message }
        let raw: String? = switch error {
        case let proof as Strk20ProofError:
            Strk20Activation.raw(proof)

        case let CoreError.InvalidInput(reason), let CoreError.Coordination(reason):
            reason

        default:
            nil
        }
        guard let raw else {
            return error is Strk20ProofError ? MultisigSetupCopy.strk20PrepareFailed : describeRefusal(error)
        }
        let friendly = FriendlyError.message(raw, context: MultisigSetupCopy.strk20PrepareFailed)
        return friendly == raw.trimmingCharacters(in: .whitespacesAndNewlines)
            ? MultisigSetupCopy.strk20PrepareFailed : redactEndpoints(text: friendly)
    }
}
