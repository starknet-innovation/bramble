import BrambleCore
import Foundation

/// A shared account's private send and unshield (the extension's `proveRelay`, then its relay
/// `submit`), in the order wallet-core runs them (`privacy/multisig_spend_tests.rs`,
/// `a_multisig_spend_holds_its_callset_with_the_frozen_fee`; `privacy/multisig_relay_tests.rs`,
/// `a_proved_multisig_spend_is_journaled_relayed_once_and_recorded`):
///
/// 1. `prepareMultisigStrk20PrivateSend` / `…Unshield` reads, prices and quotes the relay up to the
///    core's frozen review (the relay fee included), shown before anything is signed.
/// 2. The review's Sign: `confirmMultisig` compiles the CallSet with exactly that fee, and it runs
///    the register/deposit CallSet round (`collect`): held, signed here, co-owners sign, Continue
///    proves. The proof stays in the core; no intent is proposed.
/// 3. The card's Send: `submitMultisigStrk20Relay` (window reads, then the paymaster write once).
///    An unknown outcome offers "Unlock anyway" (`unlockMultisigStrk20PendingWrite`).
///
/// An expired proof (`proofExpired` at Send, `heldProofExpired` at Refresh) is forgotten by the
/// core, and the same action is reviewed afresh: a new quote, then a new CallSet round.
extension MultisigStrk20Actions {
    /// The spend form's Review: the core's frozen review of sending (`.transfer`) or unshielding
    /// (`.withdraw`) `amount` token units of `token` to `recipient`.
    func review(_ kind: Strk20CallSetKind, token: String, amount: String, recipient: String) {
        run(kind == .withdraw ? .withdraw : .transfer) { model in
            try await model.openReview(kind, token: token, amount: amount, recipient: recipient)
            return nil
        }
    }

    /// The review's Sign: compiles the CallSet with the reviewed fee and runs its round.
    func confirmSpend() {
        guard let draft = spend else { return }
        run(draft.review.kind == .unshield ? .withdraw : .transfer) { model in
            model.spend = nil
            let preparation = try await MultisigStrk20Key.detached { try draft.session.confirmMultisig() }
            return try await model.collect(preparation)
        }
    }

    /// Back from the review: the session is closed and nothing was signed.
    func discardSpend() {
        spend?.session.cancel()
        spend = nil
    }

    /// A proved card's Send: the relay write, once. Runs past `cancel`, so the answer is settled.
    func send(_ card: Strk20CallSetReview) {
        guard busy == nil else { return }
        sending = true
        run(.card(card.id)) { model in
            defer { model.sending = false }
            let read = try await model.authority()
            let walletCore = model.core, id = card.id
            let unixMs = UInt64(Date().timeIntervalSince1970 * Self.millisecondsPerSecond)
            do {
                let submission = try await MultisigStrk20Key.detached {
                    try walletCore.submitMultisigStrk20Relay(id: id, read: read, unixMs: unixMs)
                }
                switch try await model.driver().submit(submission) {
                case let .submitted(hash):
                    return MultisigTxText.fill(MultisigSetupCopy.strk20Sent, ["hash": hash])

                case .outcomeUnknown:
                    model.unlockOffered = true
                    let unknown = SendFailure(code: .submissionIndeterminate, hash: nil)
                    throw CoordinationStore.Refusal(message: SendFailureText.message(unknown))

                default:
                    throw Strk20ProofError.Refused
                }
            } catch Strk20SpendError.ProofExpired {
                try await model.reviewAgain(card)
                return FriendlyError.message(Strk20Spend.raw(.ProofExpired, unshield: false) ?? "")
            } catch let CoreError.InvalidInput(reason) where reason.contains(Self.heldScope) {
                model.unlockOffered = true
                throw CoordinationStore.Refusal(message: PrivacyCopy.unlockBody)
            }
        }
    }

    /// A proved card's Refresh (`refreshMultisigStrk20`): still in its window, or expired and
    /// forgotten, in which case the same action is reviewed again with a fresh quote.
    func refresh(_ card: Strk20CallSetReview) {
        run(.card(card.id)) { model in
            let read = try await model.authority()
            let walletCore = model.core, id = card.id
            let check = try await MultisigStrk20Key.detached {
                try walletCore.refreshMultisigStrk20(id: id, read: read)
            }
            do {
                _ = try await model.driver().refresh(check)
                return MultisigSetupCopy.strk20SendWhenReady
            } catch Strk20ProofError.HeldProofExpired {
                try await model.reviewAgain(card)
                return nil
            }
        }
    }

    /// "Unlock anyway", after the person read that the earlier write could still land.
    func unlockAnyway() {
        run(.unlock) { model in
            let walletCore = model.core, id = model.multisigId
            do {
                let released = try await MultisigStrk20Key.detached {
                    try walletCore.unlockMultisigStrk20PendingWrite(multisigId: id)
                }
                model.unlockOffered = false
                return released ? PrivacyCopy.unlockDone : PrivacyCopy.unlockNone
            } catch {
                throw CoordinationStore.Refusal(message: PrivacyCopy.unlockFailed)
            }
        }
    }

    /// The card's own terms reviewed again: its token, amount and recipient, freshly quoted.
    private func reviewAgain(_ card: Strk20CallSetReview) async throws {
        guard let token = card.tokenAddress, let raw = card.amount, let recipient = card.recipient,
              let decimals = network.tokens.first(where: { MultisigStrk20CardText.same($0.address, token) })?.decimals
        else { throw Strk20ProofError.Refused }
        try await openReview(card.kind, token: token, amount: Self.units(raw, decimals: decimals), recipient: recipient)
    }

    /// Opens the core's spend session and drives it to its review, kept as `spend`.
    private func openReview(_ kind: Strk20CallSetKind, token: String, amount: String, recipient: String) async throws {
        discardSpend()
        let read = try await authority()
        let walletCore = core, id = multisigId
        let unshield = kind == .withdraw
        do {
            let session = try await MultisigStrk20Key.detached {
                unshield
                    ? try walletCore.prepareMultisigStrk20Unshield(
                        multisigId: id, tokenAddress: token, amount: amount, recipient: recipient, read: read
                    )
                    : try walletCore.prepareMultisigStrk20PrivateSend(
                        multisigId: id, tokenAddress: token, amount: amount, recipient: recipient, read: read
                    )
            }
            let first = try session.advance(reply: .start(nowMs: 0))
            guard case let .review(review) = try await driver().spend(session, from: first) else {
                session.cancel()
                throw Strk20ProofError.Refused
            }
            spend = SpendDraft(review: review, session: session)
        } catch let error as Strk20SpendError {
            // The single-signer spend's line for this refusal, its preparation failure named by mode.
            let raw = Strk20Spend.raw(error, unshield: unshield) ?? ""
            throw CoordinationStore.Refusal(message: FriendlyError.message(raw))
        }
    }

    /// `raw` base units as token units: `1500000000000000000` at 18 decimals is `1.5`.
    static func units(_ raw: String, decimals: UInt8) -> String {
        let digits = String(raw.drop { $0 == "0" })
        let places = Int(decimals)
        let padded = String(repeating: "0", count: max(0, places + 1 - digits.count)) + digits
        let whole = padded.dropLast(places)
        let fraction = padded.suffix(places).reversed().drop { $0 == "0" }.reversed()
        return fraction.isEmpty ? String(whole) : "\(whole).\(String(fraction))"
    }

    private static let millisecondsPerSecond: Double = 1_000
    /// The core's refusal while an earlier private write of this multisig is unresolved.
    private static let heldScope = "an earlier private transaction"
}
