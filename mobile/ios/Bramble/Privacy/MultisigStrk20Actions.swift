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
/// The shared viewing key and the proof bytes never reach Swift. See mobile/docs/multisig-privacy.md §12.
@MainActor
@Observable
final class MultisigStrk20Actions {
    enum Busy: Hashable {
        case register
        case deposit
        /// The spend form's Review or the review's Sign (`MultisigStrk20Actions+Relay.swift`).
        case transfer
        case withdraw
        case unlock
        case card(String)
    }

    /// A reviewed private send or unshield, before its Sign: the core's frozen review and the
    /// session `confirmMultisig` consumes.
    struct SpendDraft {
        let review: Strk20SpendReview
        let session: Strk20SpendSession
    }

    /// The CallSet cards (`multisigStrk20Callsets`), refreshed after each action and on load.
    private(set) var cards: [Strk20CallSetReview] = []
    /// Co-owners' relay invites (`multisigStrk20RelayInvites`, `MultisigStrk20Actions+Invites.swift`).
    private(set) var invites: [Strk20RelayInviteReview] = []
    /// The ids of this multisig's live intents (`liveIntents`): a card whose `proposedIntentId` is
    /// among them is not proposed again or discarded.
    private(set) var live: Set<String> = []
    private(set) var busy: Busy?
    /// The last action's line: what it did, or a refusal (`failed`).
    private(set) var result: String?
    private(set) var failed = false
    /// The private send or unshield on review, if any.
    var spend: SpendDraft?
    /// "Unlock anyway" is offered: a relay's outcome is unknown, or an earlier private write holds
    /// this multisig.
    var unlockOffered = false
    /// A relay write is in flight: `cancel` leaves it running so its answer is settled.
    @ObservationIgnored var sending = false
    /// Opens a proposed intent's card (the screen's navigation).
    @ObservationIgnored var onProposed: (String) -> Void = { _ in /* No screen to open. */ }
    /// The running action (awaited by tests).
    @ObservationIgnored private(set) var task: Task<Void, Never>?

    @ObservationIgnored let core: WalletCore
    @ObservationIgnored let network: NetworkInfo
    @ObservationIgnored let multisigId: String
    @ObservationIgnored private let rpc: RpcTransport
    @ObservationIgnored private let relays: RelayTransport
    @ObservationIgnored private let privacy: (privacy: PrivacyTransport, rpc: RpcTransport)
    /// This wallet's vault records among the multisig's signers.
    @ObservationIgnored private let signers: () -> [String]
    /// The tracked tokens an invite's approvals are decoded against.
    @ObservationIgnored let preferences: () -> TokenPreferences
    /// The wallet's tracked tokens on this network, as the extension's review scope
    /// (`multisigStrk20ReviewScope`): the form's choices, the cards' amounts and a card's review
    /// again, so a custom token a deposit offers is one its card can name.
    var tokens: [TokenConfig] { preferences().tracked(network: network.network).map(\.token) }
    @ObservationIgnored private let publishing: (Task<NostrShareOutcome, Error>?) -> Void

    init(
        core: WalletCore,
        network: NetworkInfo,
        multisigId: String,
        rpc: RpcTransport,
        relays: RelayTransport,
        privacy: (privacy: PrivacyTransport, rpc: RpcTransport),
        signers: @escaping () -> [String],
        preferences: @escaping () -> TokenPreferences = { TokenPreferences(persisted: nil) },
        publishing: @escaping (Task<NostrShareOutcome, Error>?) -> Void
    ) {
        self.core = core
        self.network = network
        self.multisigId = multisigId
        self.rpc = rpc
        self.relays = relays
        self.privacy = privacy
        self.signers = signers
        self.preferences = preferences
        self.publishing = publishing
    }

    /// The extension's action row while the key is held: Register before the multisig is registered
    /// (`canRegister`); once it is, Deposit (`canShield`), Transfer (`canSendPrivately`) and Withdraw
    /// (`canUnshield`); nothing while the reading is unsettled, and no entry while an unsubmitted
    /// request of its kind is listed (a second would race it for the same nonce or notes; the card's
    /// Discard frees the entry).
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
            let offered: [Busy?] = [
                capabilities.canShield && !open.contains(.deposit) ? .deposit : nil,
                capabilities.canSendPrivately && !open.contains(.transfer) ? .transfer : nil,
                capabilities.canUnshield && !open.contains(.withdraw) ? .withdraw : nil
            ]
            return offered.compactMap(\.self)

        default:
            return []
        }
    }

    /// "Continue" on a card: this wallet's own request, signed to its threshold and not submitted.
    /// A register or deposit proves, or once proved proposes again unless the intent it was proposed
    /// as is still live; a relayed send or unshield only proves (once proved, its card offers Send).
    static func continues(_ card: Strk20CallSetReview, live: Set<String> = []) -> Bool {
        guard card.preparedHere, !card.submitted, card.signed >= card.threshold else { return false }
        return relayed(card.kind) ? !card.proofReady : !(card.proofReady && proposedLive(card, live: live))
    }

    /// "Discard": this device's copy of a CallSet the relay has not accepted and whose proposed
    /// intent is not live, as the core allows (`discardMultisigStrk20Callset`). A co-owner's copies
    /// are untouched.
    static func discards(_ card: Strk20CallSetReview, live: Set<String> = []) -> Bool {
        !card.submitted && !proposedLive(card, live: live)
    }

    private static func proposedLive(_ card: Strk20CallSetReview, live: Set<String>) -> Bool {
        card.proposedIntentId.map(live.contains) ?? false
    }

    /// A private send or unshield: relayed with a fee, never proposed as an intent.
    nonisolated static func relayed(_ kind: Strk20CallSetKind) -> Bool { kind == .transfer || kind == .withdraw }

    /// Whether this build offers a card's controls (Continue, Sign, Share, Send, Refresh), a
    /// co-owner's card included: a register by `canRegister`, a deposit by `canShield`, a send by
    /// `canSendPrivately` and an unshield by `canUnshield`, the last two only while the card shows
    /// the relay fee the digest also signs for (`MultisigStrk20CardText.fee`).
    static func writes(_ card: Strk20CallSetReview, capabilities: PrivacyCapabilities, tokens: [TokenConfig]) -> Bool {
        switch card.kind {
        case .register:
            capabilities.canRegister

        case .deposit:
            capabilities.canShield

        case .transfer:
            capabilities.canSendPrivately && MultisigStrk20CardText.fee(card, tokens: tokens) != nil

        case .withdraw:
            capabilities.canUnshield && MultisigStrk20CardText.fee(card, tokens: tokens) != nil
        }
    }

    /// The ids of `intents` that are live: neither stale nor rejected (the core refuses to propose a
    /// CallSet again, or discard it, while the intent it became is one of these).
    static func liveIntents(_ intents: [MultisigIntent]) -> Set<String> {
        Set(intents.filter { ![.stale, .rejected].contains($0.state) }.map(\.id))
    }

    func loadCards() async {
        let walletCore = core, id = multisigId
        guard let read = try? await authority() else { return }
        cards = (try? await MultisigStrk20Key.detached {
            try walletCore.multisigStrk20Callsets(multisigId: id, read: read)
        }) ?? []
        await loadInvites(read)
        live = Self.liveIntents((try? await MultisigStrk20Key.detached {
            try walletCore.multisigIntents(multisigId: id)
        }) ?? [])
    }

    /// Reads co-owners' relay invites under `read`; a failed read leaves none listed, so nothing can be signed.
    func loadInvites(_ read: MultisigAuthorityRead) async {
        let walletCore = core, id = multisigId, tracked = preferences()
        let now = UInt64(Date().timeIntervalSince1970)
        invites = (try? await MultisigStrk20Key.detached {
            try walletCore.multisigStrk20RelayInvites(multisigId: id, read: read, tokens: tracked, now: now)
        }) ?? []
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
            return Self.signedLine(signed.signed, threshold: signed.threshold)
        }
    }

    /// A card's Share: gift-wraps the authorization and its fragments for the saved co-signers,
    /// published as the key's share is, its publish held by the store's lock-cancel.
    func share(_ card: Strk20CallSetReview) {
        run(.card(card.id)) { model in
            let read = try await model.authority()
            let walletCore = model.core, id = card.id
            return try await model.publish { now in
                try walletCore.shareMultisigStrk20Callset(id: id, read: read, now: now)
            }
        }
    }

    /// Publishes the wraps `plan` builds at the current Unix second, held by the store's
    /// lock-cancel, and reads the result as the extension's CallSet share does.
    func publish(_ plan: @escaping @Sendable (UInt64) throws -> NostrPublishPlan) async throws -> String {
        let walletCore = core, transport = relays
        let now = UInt64(Date().timeIntervalSince1970)
        let publish = Task.detached(priority: .userInitiated) { () async throws -> NostrShareOutcome in
            let wraps = try plan(now)
            await transport.publish(wraps, policy: try walletCore.relayPolicy())
            try Task.checkCancellation()
            return try wraps.outcome()
        }
        publishing(publish)
        defer { publishing(nil) }
        return try Self.shared(try await publish.value)
    }

    /// "You signed. Waiting for co-owners." below the threshold, else "You signed."
    static func signedLine(_ signed: UInt32, threshold: UInt32) -> String {
        signed < threshold ? MultisigSetupCopy.strk20SignedWaiting : MultisigSetupCopy.strk20Signed
    }

    /// A card's Discard: forgets this device's copy of the CallSet, its held request and proof.
    func discard(_ card: Strk20CallSetReview) {
        run(.card(card.id)) { model in
            let walletCore = model.core, multisig = model.multisigId, id = card.id
            try await MultisigStrk20Key.detached {
                try walletCore.discardMultisigStrk20Callset(multisigId: multisig, callsetId: id)
            }
            return MultisigSetupCopy.strk20Discarded
        }
    }

    /// A card's Continue: proves the signed request and freezes its intent, or, once proved,
    /// freezes it again (a failed or interrupted proposal; the core reads the stored proof).
    func resume(_ card: Strk20CallSetReview) {
        run(.card(card.id)) { model in
            card.proofReady ? try await model.propose(card.id)
                : try await model.prove(card.id, relayed: Self.relayed(card.kind))
        }
    }

    /// Stops the running action, except a relay write already under way (its answer must reach
    /// the core). A review on screen is closed.
    func cancel() {
        spend?.session.cancel()
        spend = nil
        if sending { return }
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
    func collect(_ session: Strk20CallSetPreparation) async throws -> String {
        guard case let .held(review) = try await driver().callSet(session) else { throw Strk20ProofError.Refused }
        let signed = try await signLocally(review.id)
        guard signed.signed >= signed.threshold else { return MultisigSetupCopy.strk20Waiting }
        return try await prove(signed.id, relayed: Self.relayed(review.kind))
    }

    /// Round two: the proof, then for a register or deposit the proof-bearing intent, whose card
    /// opens; a relayed send or unshield waits on its card's Send.
    private func prove(_ id: String, relayed: Bool) async throws -> String {
        let read = try await authority()
        let walletCore = core
        let session = try await MultisigStrk20Key.detached {
            try walletCore.resumeMultisigStrk20Callset(id: id, read: read)
        }
        guard case let .callSetProved(proved, _) = try await driver().callSet(session) else {
            throw Strk20ProofError.Refused
        }
        return relayed ? MultisigSetupCopy.strk20SendWhenReady : try await propose(proved)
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
        let read = try await authority()
        let walletCore = core
        return try await firstSigner { signer in
            try walletCore.signMultisigStrk20Callset(id: id, signerAccountId: signer, read: read)
        }
    }

    /// Runs `sign` with each of this wallet's signers in turn until the core accepts one.
    func firstSigner<T: Sendable>(_ sign: @escaping @Sendable (String) throws -> T) async throws -> T {
        // ponytail: tries each local signer in turn; a per-card "who signed" from the core would pick directly.
        // The extension's refusal when no local account signs for this multisig.
        var refusal: Error = CoordinationStore.Refusal(
            message: FriendlyError.message("selected account is not a current Argent multisig signer")
        )
        for signer in signers() {
            do {
                return try await MultisigStrk20Key.detached { try sign(signer) }
            } catch {
                refusal = error
            }
        }
        throw refusal
    }

    func driver() -> Strk20ProofDriver {
        Strk20ProofDriver(
            endpoint: RpcEndpoint(network: network, transport: privacy.rpc),
            network: network.network,
            privacy: privacy.privacy
        )
    }

    func authority() async throws -> MultisigAuthorityRead {
        try await MultisigStrk20Key.authority(core: core, multisigId: multisigId, network: network, rpc: rpc)
    }

    /// Runs one action, then reloads the cards. A proof refusal reads the extension's copy
    /// (`Strk20Activation.raw`), else "Couldn't prepare this private action."; others `describeRefusal`.
    func run(_ action: Busy, _ body: @escaping @MainActor (MultisigStrk20Actions) async throws -> String?) {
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

        case let spend as Strk20SpendError:
            Strk20Spend.raw(spend, unshield: false)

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
