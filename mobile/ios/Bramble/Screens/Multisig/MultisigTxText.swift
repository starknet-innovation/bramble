import BrambleCore

/// The extension's words for multisig transactions (`i18n/messages/multisig*.ts`,
/// `review-steps-multisig.ts`), byte for byte. Summaries and refusals are never here: a summary is
/// the core's review of the calls (`MultisigIntent.summary`), shown as it comes, and a refusal is
/// the core's reason through the extension's friendly copy (`describeRefusal`).
enum MultisigTxText {
    static let transactions = "Transactions"
    static let send = "Send"
    static let signers = "Signers"
    static let newTransaction = "New transaction"
    static let reviewTransaction = "Review transaction"
    static let amountToSend = "Amount to send"
    static let recipient = "To"
    static let token = "Token"
    static let noTokens = "No tracked tokens are available for this multisig."
    static let ready = "Transaction ready for multisig review"
    static let sendAnyway = "Send anyway"
    static let importTransaction = "Import transaction"
    static let intentPackage = "Intent package"
    static let importNote = "Import only the full immutable package. The wallet re-hashes every signed field "
        + "and requires this exact account, chain, nonce, class and current signer authority."
    static let verifyImport = "Verify and import"
    static let verified = "Intent verified and ready to review"
    static let nothingImport = "Nothing to sign. Import a transaction to review it here."
    static let waiting = "Waiting for a signature"
    static let attention = "Needs attention"
    static let needingYou = "Transactions needing you"
    static let gone = "This transaction is no longer available."
    static let sign = "Sign reviewed transaction"
    static let submit = "Submit transaction"
    static let copyPackage = "Copy transaction package"
    static let signerSelect = "Signer in this wallet"
    static let signatures = "Signatures"
    static let maxFee = "Maximum network fee"
    static let technical = "Technical details"
    static let hash = "Transaction hash"
    static let nonce = "Nonce"
    static let copyHash = "Copy transaction hash"
    static let submittedKicker = "Submitted to Starknet"
    static let current = "Current signers"
    static let addParticipant = "Add participant"
    static let enterKey = "Enter a public key"
    static let newThreshold = "New approval threshold"
    static let approvalsAfterAdding = "Approvals after adding"
    static let approvalsAfterRemoval = "Approvals after removal"
    static let reviewAddition = "Review signer addition"
    static let reviewRemoval = "Review removal"
    static let reviewThreshold = "Review threshold change"
    static let changeReady = "Signer change ready for multisig review"

    static func signatureCount(_ intent: MultisigIntent) -> String {
        "\(intent.signedPublicKeys.count) of \(intent.threshold)"
    }

    static func signed(_ intent: MultisigIntent) -> String {
        "Exact transaction signed (\(intent.signedPublicKeys.count)/\(intent.threshold))"
    }

    static func submitted(_ hash: String) -> String { "Transaction submitted to Starknet: \(hash)" }

    /// A list row's supporting text (`compactIntentList`): its state, then its signatures.
    static func status(_ intent: MultisigIntent) -> String {
        let state: String
        switch intent.state {
        case .ready:
            state = "Ready to submit"

        case .stale:
            let full = intent.signedPublicKeys.count == Int(intent.threshold)
            state = "Out of date · " + (full ? "ready to retry" : "needs review")

        case .collecting:
            state = "Awaiting signatures"

        case .submitted, .accepted, .rejected:
            state = submittedKicker
        }
        return "\(state) · \(signatureCount(intent))"
    }

    /// `intentAction`: what the intent card offers and the note beside it. `signers` is the card's
    /// review (`MultisigIntentReview.hasFreshAuthority`): `.changed`, which a review that could not
    /// be read also is, offers nothing to sign or submit, only the current signers, as the
    /// extension's card; `.reading` offers nothing yet. A stale card offers "Update network fee"
    /// (or "Continue fee-updated transaction" once `hasReplacement`, "Create current transaction"
    /// while short of the threshold) and, when fully signed, the unchanged-fee retry beside it; one
    /// the chain rejected or reverted (`staleOutcome`) offers only "Propose again", never a retry.
    /// `isReplacement` (a fee-updated version of a stale one) says its approvals start again.
    static func action(
        _ intent: MultisigIntent,
        canSign: Bool,
        holdsSigner: Bool,
        signers: SignerCheck,
        hasReplacement: Bool = false,
        isReplacement: Bool = false
    ) -> (IntentAction, String?) {
        if isOpen(intent), signers != .match {
            return signers == .changed ? (.reviewSigners, MultisigCopy.noteSignersChanged) : (.nothing, nil)
        }
        let (action, note) = stateAction(
            intent,
            canSign: canSign,
            holdsSigner: holdsSigner,
            hasReplacement: hasReplacement
        )
        guard isReplacement else { return (action, note) }
        let replaced = fill(MultisigCopy.noteReplacement, [
            "fresh": freshApprovals(intent.threshold),
            "signed": "\(intent.signedPublicKeys.count)"
        ])
        return (action, replaced)
    }

    private static func stateAction(
        _ intent: MultisigIntent,
        canSign: Bool,
        holdsSigner: Bool,
        hasReplacement: Bool
    ) -> (IntentAction, String?) {
        switch intent.state {
        case .ready:
            return (.submit, nil)

        case .stale where intent.staleOutcome != nil:
            return settledStaleAction(intent, hasReplacement: hasReplacement)

        case .stale:
            let full = intent.signedPublicKeys.count == Int(intent.threshold)
            // Only a fee refusal at an unmoved nonce reads as refused; anything else may have
            // been sent by a co-signer (audit M3). No sentence says nothing was sent.
            let lead = staleLead(intent.staleReason)
            let note = full
                ? fill(hasReplacement ? MultisigCopy.noteContinueFeeUpdated : MultisigCopy.noteUpdateFee, [
                    "lead": lead,
                    "fresh": freshApprovals(intent.threshold),
                    "approvals": approvals(MultisigCopy.approvalsOne, MultisigCopy.approvalsMany, intent.threshold)
                ])
                : fill(MultisigCopy.noteOutOfDate, ["lead": lead])
            let label = hasReplacement
                ? MultisigCopy.actionContinueFeeUpdated
                : full ? MultisigCopy.actionUpdateFee : MultisigCopy.actionCreateCurrent
            return (.updateFee(label: label, retry: full), note)

        case .collecting where canSign:
            return (.sign, nil)

        case .collecting:
            return (.copyPackage, holdsSigner ? MultisigCopy.noteAlreadySigned : MultisigCopy.noteNoSigner)

        case .submitted, .accepted, .rejected:
            return (.nothing, MultisigCopy.noteNothingLeft)
        }
    }

    /// `settledStaleAction`: a stale version whose own hash the chain answered for (rejected, so
    /// never included, or reverted, spending its nonce and fee). It is never retried as signed;
    /// its calls go out again only as a new proposal collecting fresh approvals.
    private static func settledStaleAction(_ intent: MultisigIntent, hasReplacement: Bool) -> (IntentAction, String?) {
        let lead = switch intent.staleOutcome {
        case .reverted:
            MultisigCopy.staleReverted

        case .rejected:
            MultisigCopy.staleNotSentOther

        default:
            MultisigCopy.staleNotSent
        }
        let note = fill(hasReplacement ? MultisigCopy.noteContinueNewProposal : MultisigCopy.noteProposeAgain, [
            "lead": lead,
            "fresh": freshApprovals(intent.threshold)
        ])
        let label = hasReplacement ? MultisigCopy.actionContinueNewProposal : MultisigCopy.actionProposeAgain
        return (.updateFee(label: label, retry: false), note)
    }

    /// The notice once a stale card's version opens: "Ready to review." after "Propose again" (a
    /// version the chain answered for), else the fee-updated one (`data-ms-propose-again`).
    static func updatedNotice(_ stale: MultisigIntent) -> String {
        stale.staleOutcome == nil ? MultisigCopy.intentsFeeUpdatedReady : MultisigCopy.intentsReadyToReview
    }

    /// A share's result (`data-ms-share`): the success copy once every co-signer was reached; a
    /// partial delivery is an error, with the extension's retry copy.
    static func shareResult(_ outcome: NostrShareOutcome) throws -> String {
        guard outcome.recipients >= outcome.totalRecipients else {
            throw CoordinationStore.Refusal(
                message: "Reached \(outcome.recipients) of \(outcome.totalRecipients) co-signers. "
                    + "Share again to retry the remaining delivery."
            )
        }
        let template = outcome.recipients == 1 ? MultisigCopy.intentsSharedOne : MultisigCopy.intentsSharedMany
        return fill(template, ["count": "\(outcome.recipients)"])
    }

    /// What a stale card says first about why it went stale.
    private static func staleLead(_ reason: StaleReason?) -> String {
        switch reason {
        case .fee:
            MultisigCopy.staleFeeRefused

        case .proof:
            MultisigCopy.staleProofExpired

        default:
            MultisigCopy.staleMayHaveBeenSent
        }
    }

    private static func freshApprovals(_ count: UInt32) -> String {
        approvals(MultisigCopy.freshApprovalsOne, MultisigCopy.freshApprovalsMany, count)
    }

    /// "{count} approval(s)" or "{count} fresh approval(s)".
    private static func approvals(_ one: String, _ many: String, _ count: UInt32) -> String {
        fill(count == 1 ? one : many, ["count": "\(count)"])
    }

    /// The extension's `t()` placeholders: each `{name}` becomes its value.
    static func fill(_ template: String, _ values: [String: String]) -> String {
        values.reduce(template) { text, entry in text.replacingOccurrences(of: "{\(entry.key)}", with: entry.value) }
    }

    /// `configReviewView`'s threshold line: before (the intent's snapshot, which the core decodes
    /// the change against) and after.
    static func changeThreshold(_ intent: MultisigIntent, current: Int, next: ArgentMultisigConfig) -> String {
        fill(MultisigCopy.changeThreshold, [
            "before": "\(intent.threshold)",
            "beforeTotal": "\(current)",
            "after": "\(next.threshold)",
            "afterTotal": "\(next.signerPublicKeys.count)"
        ])
    }

    /// "Resulting threshold · t of n".
    static func resultingThreshold(_ next: ArgentMultisigConfig) -> String {
        fill(MultisigCopy.changeResultingThreshold, [
            "threshold": "\(next.threshold)",
            "total": "\(next.signerPublicKeys.count)"
        ])
    }

    /// `configReviewView`'s exact change: one "Add <key>" or "Remove <key>" line per key (a
    /// replacement removes, then adds), shortened as the extension shortens it, with the key to
    /// copy whole and the copy control's label. A threshold change has none.
    static func changeLines(_ change: ConfigChange) -> [ChangeLine] {
        let add = { (key: String) in
            ChangeLine(
                text: shortLine(fill(MultisigCopy.changeAdd, ["key": key])),
                key: key,
                copyLabel: MultisigCopy.changeCopyAdd
            )
        }
        let remove = { (key: String) in
            ChangeLine(
                text: shortLine(fill(MultisigCopy.changeRemove, ["key": key])),
                key: key,
                copyLabel: MultisigCopy.changeCopyRemove
            )
        }
        switch change {
        case let .addSigners(keys, _):
            return keys.map(add)

        case let .removeSigners(keys, _):
            return keys.map(remove)

        case .changeThreshold:
            return []

        case let .replaceSigner(added, removed):
            return [remove(removed), add(added)]
        }
    }

    /// `changedSignerLine`'s widths: a line longer than `whole` keeps its first `head` and last `tail`.
    private enum ShortLine {
        static let whole = 24
        static let head = 14
        static let tail = 6
    }

    /// `changedSignerLine`: whole up to 24 characters, else its first 14 and last 6.
    private static func shortLine(_ line: String) -> String {
        line.count > ShortLine.whole ? "\(line.prefix(ShortLine.head))…\(line.suffix(ShortLine.tail))" : line
    }

    /// The card's label (`intentCard`'s kicker): a fee-updated version of an attempt that went
    /// stale, or a stale one; nil for an ordinary reviewed transaction, which the screen's title
    /// already names.
    static func kicker(_ intent: MultisigIntent, among intents: [MultisigIntent]) -> String? {
        if isFeeReplacement(intent, among: intents) { return MultisigCopy.cardFeeUpdated }
        return intent.state == .stale ? MultisigCopy.staleLabel : nil
    }

    /// `isFeeReplacementIntent`: an open intent whose exact action a stale one of the same multisig
    /// already froze (`sameAction`). The core stores calls, nonce and signer GUIDs canonical, so
    /// plain equality is the extension's felt comparison.
    static func isFeeReplacement(_ intent: MultisigIntent, among intents: [MultisigIntent]) -> Bool {
        [.collecting, .ready].contains(intent.state) && intents.contains { stale in
            stale.state == .stale && stale.id != intent.id && stale.multisigId == intent.multisigId
                && stale.threshold == intent.threshold && stale.signerGuids == intent.signerGuids
                && stale.nonce == intent.nonce && stale.calls == intent.calls
        }
    }

    /// The card's risk panel (`reviewPanel`): the core's flags, then, unless the chain's signers
    /// still match the intent, the extension's signers-changed sentence. A review that could not be
    /// read says the same, since nothing proves the signers still match.
    static func risks(_ review: MultisigIntentReview?) -> [String] {
        (review?.riskFlags.map(\.message) ?? [])
            + (review?.hasFreshAuthority == true ? [] : [MultisigCopy.cardSignersChanged])
    }

    /// How a plan ended, in the extension's words. Send's generated copy where the failure is the
    /// same; the multisig table (`friendly-error-copy-multisig.ts`) where it is the multisig's own.
    static func failure(_ failure: MultisigTxFailure) -> String {
        switch failure {
        case .wrongChain:
            SendCopy.failureWrongChain

        case .preparationUnavailable:
            SendCopy.failurePreparationUnavailable

        case .hashMismatch:
            SendCopy.failureHashMismatch

        case .submissionIndeterminate:
            SendCopy.failureIndeterminate

        case .feeExpired:
            "The network refused this version: the fee rose above what was signed."

        case .alreadySent:
            "This transaction was already sent."

        case .resendUnconfirmed:
            "This may already have been sent by another signer. Press again to send it anyway."

        case .notStored:
            "This transaction could not be saved for the signers."

        case .locked:
            "The wallet is locked"

        case .nodeError, .boundsOutOfRange:
            SendCopy.failureDefault
        }
    }
}

/// Whether the chain's signers still match an intent, as the card's review last said.
enum SignerCheck: Equatable {
    case reading, match, changed

    init(_ review: MultisigIntentReview?) { self = review?.hasFreshAuthority == true ? .match : .changed }
}

/// The one action an intent card offers. `updateFee` is a stale card's: proposing its calls again
/// at the current fee under `label`, with the unchanged-fee retry beside it when `retry` (never for
/// a version the chain rejected or reverted, whose label is "Propose again").
enum IntentAction: Equatable {
    case sign, submit, copyPackage, reviewSigners, nothing
    case updateFee(label: String, retry: Bool)
}

/// One line of a signer change: what it reads, the key it copies, and its copy control's label.
struct ChangeLine: Equatable {
    let text: String
    let key: String
    let copyLabel: String
}
