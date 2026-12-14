import BrambleCore
import Foundation

/// Multisig transactions (M18, mobile/docs/multisig-transactions.md): propose, co-sign, submit and
/// import, around wallet-core's `multisig_tx_ops`. The core builds and reviews every call, signs
/// inside itself by vault record, and judges every reply; this only moves bytes and keeps no key.
/// Every chain read is fresh, so the core's stale-intent and resend guards see the chain as it is.
extension CoordinationStore {
    /// Milliseconds per second, for the wall clock the core files a found transaction at.
    private static let millisecondsPerSecond: Double = 1_000

    var nowMs: UInt64 { UInt64(Date().timeIntervalSince1970 * Self.millisecondsPerSecond) }

    /// The signing intents stored for a multisig, newest first; empty when the core refuses.
    /// Submitted intents are settled first (`MultisigTxDriver.settle`), so one the chain has
    /// accepted or rejected leaves "Submitted to Starknet" on this read.
    func intents(of multisigId: String) async -> [MultisigIntent] {
        let listed = await storedIntents(of: multisigId)
        let settled = await MultisigTxDriver.settle(
            listed,
            of: multisigId,
            core: core,
            network: wallet.networkInfo,
            transport: rpc
        )
        return settled ? await storedIntents(of: multisigId) : listed
    }

    /// The intents stored for a multisig as filed, unsettled; empty when the core refuses.
    func storedIntents(of multisigId: String) async -> [MultisigIntent] {
        let walletCore = core
        return (try? await work { try walletCore.multisigIntents(multisigId: multisigId) }) ?? []
    }

    /// Freezes and stores `request` from `record` (`prepareIntent`) after a fresh authority read.
    /// `confirmResend` is the person's "Send anyway" after `ResendUnconfirmed`. Throws the core's
    /// refusal, or `MultisigTxError` with how the plan ended.
    func propose(
        _ request: MultisigProposalRequest,
        from record: MultisigRecord,
        confirmResend: Bool = false
    ) async throws -> MultisigIntent {
        let network = wallet.networkInfo, transport = rpc, walletCore = core
        let tokens = wallet.portfolio.preferences
        let read = try await ChainReads.authority(of: record.address, on: network, via: transport)
        let proposal = try await work {
            try walletCore.proposeMultisigTransaction(
                read: read,
                request: request,
                tokens: tokens,
                confirmResend: confirmResend
            )
        }
        let step = try await MultisigTxDriver.run(proposal, network: network, transport: transport)
        guard case .proposed = step, let intent = proposal.intent() else { throw MultisigTxError(step) }
        await refresh()
        return intent
    }

    /// Co-signs `intent` with the vault record `accountId`; the core signs the frozen hash.
    func sign(_ intent: MultisigIntent, with accountId: String) async throws -> MultisigIntent {
        let read = try await intentRead(intent.id), walletCore = core
        let signed = try await work {
            try walletCore.signMultisigIntent(intentId: intent.id, signerAccountId: accountId, state: read)
        }
        await refresh()
        return signed
    }

    /// Sends a ready (or fee-stale) intent's threshold signature exactly once; returns the hash.
    func submit(_ intent: MultisigIntent) async throws -> String {
        let network = wallet.networkInfo, transport = rpc, walletCore = core
        let read = try await intentRead(intent.id)
        let submission = try await work { try walletCore.submitMultisigIntent(intentId: intent.id, state: read) }
        let step = try await MultisigTxDriver.run(submission, network: network, transport: transport)
        await refresh()
        guard case .submitted(let hash) = step else { throw MultisigTxError(step) }
        return hash
    }

    /// The intent card's review (`multisig_intent_review`, the extension's `intentCard`): each frozen
    /// call's summary and flags under the person's tokens, and whether a fresh read of the
    /// multisig's authority still holds the intent's signers. Nil when the core refuses (a locked
    /// wallet, an intent gone); an unreachable chain comes back with `hasFreshAuthority` false.
    /// Either way the card offers neither Sign nor Submit.
    func review(_ intent: MultisigIntent) async -> MultisigIntentReview? {
        let network = wallet.networkInfo, transport = rpc, walletCore = core
        let tokens = wallet.portfolio.preferences
        guard let read = try? await ChainReads.authority(of: intent.sender, on: network, via: transport) else {
            return nil
        }
        return try? await work {
            try walletCore.multisigIntentReview(intentId: intent.id, tokens: tokens, read: read)
        }
    }

    /// Imports a co-signer's package for `record` against a fresh read of it. The core drops the
    /// package's own summary and lifecycle and reviews the calls itself.
    func importIntent(_ package: String, into record: MultisigRecord) async throws -> MultisigIntent {
        let network = wallet.networkInfo, walletCore = core, tokens = wallet.portfolio.preferences
        let read = try await ChainReads.state(of: record.address, on: network, via: rpc)
        let text = package.trimmingCharacters(in: .whitespacesAndNewlines)
        let imported = try await work {
            try walletCore.importMultisigIntent(package: text, state: read, tokens: tokens)
        }
        await refresh()
        return imported
    }

    /// "Update network fee" on the stale `stale` (`openUpdatedIntent`): the fee-updated version
    /// already stored (`multisig_fee_replacement`), else its own stored calls proposed again at the
    /// current nonce and fee (`Repropose`; the host names the intent, never its calls). The
    /// proposal's resend guard applies: `confirmResend` is the person's "Send anyway".
    func updatedIntent(for stale: MultisigIntent, confirmResend: Bool = false) async throws -> MultisigIntent {
        if let existing = try await feeReplacement(for: stale) { return existing }
        guard let record = multisigs.first(where: { $0.id == stale.multisigId }) else {
            throw CoreError.InvalidInput(reason: "That transaction is unavailable")
        }
        return try await propose(.repropose(intentId: stale.id), from: record, confirmResend: confirmResend)
    }

    /// `feeReplacementIntentFor`: the open fee-updated version of the stale `stale` with the most
    /// signatures, or nil. The stale card reads it for its "Continue" label.
    func feeReplacement(for stale: MultisigIntent) async throws -> MultisigIntent? {
        let walletCore = core, id = stale.id
        return try await work { try walletCore.multisigFeeReplacement(intentId: id) }
    }

    /// Deletes `intent` (`removeIntent`); the core keeps it out of later syncs and refuses while
    /// its submission is under way.
    func remove(_ intent: MultisigIntent) async throws {
        let walletCore = core, id = intent.id
        try await work { try walletCore.removeMultisigIntent(intentId: id) }
        await refresh()
    }

    /// Adds a co-signer's pasted signature to the collecting `intent` (`importSignature`) against a
    /// fresh read; the core verifies it over the frozen hash before it counts.
    func importSignature(_ fragment: SignatureFragment, into intent: MultisigIntent) async throws -> MultisigIntent {
        let read = try await intentRead(intent.id), walletCore = core
        let imported = try await work {
            try walletCore.importMultisigSignature(
                intentId: intent.id,
                publicKey: fragment.publicKey,
                r: fragment.sigR,
                s: fragment.sigS,
                state: read
            )
        }
        await refresh()
        return imported
    }

    /// Co-signs `intent` on the Ledger that holds `account` (`sign_multisig_intent_on_device`)
    /// through the "Confirm on your Ledger" sheet. Returns the stored intent, or nil when the
    /// person cancelled on the sheet (nothing was signed). The core builds every APDU and verifies
    /// the device's signature before storing it; this relays bytes unread.
    func signOnDevice(
        _ intent: MultisigIntent,
        with account: AccountRecord,
        device: (any DeviceSigning)? = nil
    ) async throws -> MultisigIntent? {
        let read = try await intentRead(intent.id), walletCore = core
        let signing = try await work {
            try walletCore.signMultisigIntentOnDevice(intentId: intent.id, signerAccountId: account.id, state: read)
        }
        let ledger = device ?? LedgerSigner.shared
        defer { ledger.finish() }
        let signed = try await MultisigDeviceDriver.run(signing, device: ledger, account: account)
        await refresh()
        guard signed else { return nil }
        return await storedIntents(of: intent.multisigId).first { $0.id == intent.id }
    }

    /// This wallet's accounts that may still sign `intent`: members of the snapshot it was frozen
    /// against that have not signed it. The core checks membership again when it signs.
    func availableSigners(for intent: MultisigIntent) -> [AccountRecord] {
        let signed = Set(intent.signedPublicKeys.compactMap { try? argentSignerGuid(publicKey: $0) })
        let members = Set(intent.signerGuids)
        return wallet.records.filter { record in
            guard let guid = try? argentSignerGuid(publicKey: record.publicKey) else { return false }
            return members.contains(guid) && !signed.contains(guid)
        }
    }

    /// Whether any of this wallet's accounts is in `intent`'s signer snapshot.
    func holdsSigner(for intent: MultisigIntent) -> Bool {
        let members = Set(intent.signerGuids)
        return wallet.records.contains { record in
            (try? argentSignerGuid(publicKey: record.publicKey)).map(members.contains) == true
        }
    }

    /// The read a sign or submit takes, made by the core for that intent, over each endpoint.
    private func intentRead(_ id: String) async throws -> MultisigStateRead {
        let walletCore = core, now = nowMs
        return try await ChainReads.multisig(on: wallet.networkInfo, via: rpc) {
            try walletCore.multisigIntentRead(intentId: id, nowMs: now)
        } status: { $0.status() }
    }
}

/// Collecting, ready and stale intents still need someone; the rest are done or on chain.
func isOpen(_ intent: MultisigIntent) -> Bool {
    [.collecting, .ready, .stale].contains(intent.state)
}

/// A multisig step's refusal as the screen shows it: the core's refusal (`InvalidInput`, or a
/// relay share's `Coordination`) read through the extension's friendly copy (`FriendlyError`), as
/// the side panel's multisig screens show it, then redacted like every failure text; the app's own
/// `Refusal` as written; any other error as `describe` words it.
func describeRefusal(_ error: Error) -> String {
    if let refusal = error as? CoordinationStore.Refusal { return refusal.message }
    switch error as? CoreError {
    case let .InvalidInput(reason)?, let .Coordination(reason)?:
        return redactEndpoints(text: FriendlyError.message(reason))

    default:
        return describe(error)
    }
}

/// How a multisig plan ended when it did not reach its goal; the message is the extension's. A
/// gateway refusal (nothing was sent, the intent can be submitted again) reads as the core's
/// sentence for its code, as the side panel shows `RpcGatewayRefusalError`.
struct MultisigTxError: LocalizedError {
    let failure: MultisigTxFailure?
    /// The gateway's pre-forward code when it refused the submission.
    let gatewayCode: String?

    init(_ step: MultisigTxStep) {
        switch step {
        case let .failed(failure):
            self.failure = failure
            gatewayCode = nil

        case let .gatewayRefused(code):
            failure = nil
            gatewayCode = code

        default:
            failure = nil
            gatewayCode = nil
        }
    }

    var errorDescription: String? {
        failure.map(MultisigTxText.failure)
            ?? gatewayCode.flatMap { gatewayRefusalMessage(code: $0) }
            ?? SendCopy.failureDefault
    }
}

/// A co-signer's pasted signature (`parseArgentMultisigSignature`): a JSON object with exactly
/// `publicKey`, `r` and `s`, each a string. The core checks each is a canonical non-zero felt and
/// verifies the signature; anything else is refused here as "That signature isn't valid".
struct SignatureFragment: Equatable {
    let publicKey: String
    /// The signature's `r` and `s`.
    let sigR: String
    let sigS: String

    init?(_ text: String) {
        guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              Set(object.keys) == ["publicKey", "r", "s"],
              let key = object["publicKey"] as? String,
              let first = object["r"] as? String,
              let second = object["s"] as? String else { return nil }
        publicKey = key
        sigR = first
        sigS = second
    }
}

/// The class hash an intent was frozen against (`configSnapshot.classHash` in its package, which
/// the core writes); nil when the package does not carry one.
func snapshotClassHash(_ intent: MultisigIntent) -> String? {
    let package = try? JSONSerialization.jsonObject(with: Data(intent.package.utf8)) as? [String: Any]
    let snapshot = (package?["intent"] as? [String: Any])?["configSnapshot"] as? [String: Any]
    return snapshot?["classHash"] as? String
}

/// Relays one Ledger co-signature (`MultisigDeviceSigning`) through the device sheet: each APDU
/// out unread and its answer back, a refusal parked until the person tries again or cancels.
enum MultisigDeviceDriver {
    /// True once the core stored the signature; false when the person cancelled on the sheet.
    /// Throws the core's refusal (a lock, the intent moved, a signature it could not verify).
    @MainActor
    static func run(
        _ signing: any MultisigDeviceSigningProtocol,
        device: any DeviceSigning,
        account: AccountRecord
    ) async throws -> Bool {
        var step = try signing.start()
        while true {
            switch step {
            case .signed:
                return true

            case let .device(apdu):
                switch await device.exchange(apdu, for: account) {
                case let .device(reply)?:
                    step = try signing.reply(reply: reply)

                case let .deviceFailure(failure)?:
                    step = try signing.transportFailure(failure: failure)

                default:
                    return false
                }

            case let .deviceRetry(reason):
                guard await device.refused(reason, for: account) else { return false }
                step = try signing.retry()
            }
        }
    }
}

/// A multisig plan the core hands out.
protocol MultisigTxPlan: Sendable {
    func advance(reply: StepReply) throws -> MultisigTxStep
}

extension MultisigProposal: MultisigTxPlan {}
extension MultisigSubmission: MultisigTxPlan {}
extension Strk20AccountProposal: MultisigTxPlan {}

/// Relays one multisig plan's steps over one bound endpoint (`RpcEndpoint`: the endpoint that
/// proves the chain serves the whole plan; a write is sent exactly once, never redirected).
enum MultisigTxDriver {
    static func run(
        _ plan: some MultisigTxPlan,
        network: NetworkInfo,
        transport: RpcTransport
    ) async throws -> MultisigTxStep {
        let endpoint = RpcEndpoint(network: network, transport: transport)
        var reply = StepReply.start
        while true {
            let step = try plan.advance(reply: reply)
            guard case let .rpc(id, body, purpose, isWrite) = step else { return step }
            reply = await endpoint.exchange(id: id, body: body, purpose: purpose, write: isWrite)
        }
    }

    /// Reads the status of each of `intents`' submitted transactions through `refresh_activity`
    /// for `multisigId` (wallet-core #115: a multisig's submissions are filed under its id), as
    /// Activity's observation does for an account. The plan never signs; the core settles the
    /// intent from the updated row on its next list read. A refused or failed read leaves the
    /// intent submitted for a later list. Returns whether any read ran.
    static func settle(
        _ intents: [MultisigIntent],
        of multisigId: String,
        core: WalletCore,
        network: NetworkInfo,
        transport: RpcTransport
    ) async -> Bool {
        var ran = false
        for intent in intents where intent.state == .submitted {
            guard let hash = intent.broadcastTransactionHash,
                  let plan = try? core.refreshActivity(accountId: multisigId, hash: hash) else { continue }
            _ = try? await SendDriver(plan: plan, network: network, transport: transport).run(from: .start)
            ran = true
        }
        return ran
    }
}
