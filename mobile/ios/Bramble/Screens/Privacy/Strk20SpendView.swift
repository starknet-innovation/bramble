import BrambleCore
import SwiftUI

/// A private send or unshield (the extension's Send with a private source, `transfer-mode.ts`):
/// recipient, destination balance and amount, the preparing wait, the review, the working wait,
/// then the relay's answer. Copy is the extension's: Send's for a private send, Unshield's when
/// the value returns to this account's public balance.
struct Strk20SpendView: View {
    @Environment(\.skin) private var skin
    @Bindable var model: Strk20Spend
    let leave: () -> Void
    let viewActivity: () -> Void

    var body: some View {
        switch model.stage {
        case .form:
            form

        case .proving:
            VStack(spacing: BrambleSpace.lg) {
                ProgressView().controlSize(.large)
                PrivacyHeading(title: model.unshields ? PrivacyCopy.unshieldPreparing : SendCopy.preparing)
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(ActivationView.liveness(
                        nil,
                        elapsed: context.date.timeIntervalSince(model.started),
                        hint: PrivacyCopy.provingHint
                    ))
                    .brambleText(BrambleTypeScale.label)
                    .foregroundStyle(skin.muted)
                    .multilineTextAlignment(.center)
                }
                PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
            }

        case let .review(review):
            SpendReviewCard(
                review: review, sender: model.accountAddress, unshields: model.unshields, edit: model.edit
            ) { model.submit() }

        case .working:
            VStack(spacing: BrambleSpace.lg) {
                ProgressView().controlSize(.large)
                PrivacyHeading(title: model.unshields ? PrivacyCopy.unshieldWorking : SendCopy.workingTitle)
            }

        case let .submitted(hash):
            Strk20SubmittedView(hash: hash, viewActivity: viewActivity, leave: leave)

        case let .failure(message, unknown, retry):
            SendOutcomeLayout(
                icon: .alert,
                tint: unknown ? skin.warning : skin.danger,
                title: unknown
                    ? PrivacyCopy.failureStatusUnknown
                    : (model.unshields ? PrivacyCopy.unshieldFailed : PrivacyCopy.sendFailed),
                message: message,
                copyMessageLabel: PrivacyCopy.failureCopyDetails
            ) {
                if unknown {
                    PillButton(PrivacyCopy.actionViewActivity, icon: .activity, action: viewActivity)
                } else if retry {
                    PillButton(PrivacyCopy.retry, action: model.edit)
                }
                PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
            }
        }
    }

    /// "Send to", the destination balance switch, the amount, then "Review".
    private var form: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.lg) {
            BrambleField(
                label: SendCopy.sendTo,
                placeholder: SendCopy.recipientPlaceholder,
                text: $model.recipient,
                mono: true
            )
            switch model.destination {
            case .publicBalance:
                PillButton(PrivacyCopy.bucketToPrivate, kind: .secondary, icon: .lock) {
                    model.destination = .privateBalance
                }
                .disabled(!PrivacyWrites.capabilities.canSendPrivately)

            case .privateBalance:
                PillButton(PrivacyCopy.bucketToPublic, kind: .secondary) { model.destination = .publicBalance }
                    .disabled(!PrivacyWrites.capabilities.canUnshield)
            }
            BrambleField(
                label: model.unshields ? PrivacyCopy.unshieldAmount : SendCopy.amountLabel,
                placeholder: model.token.symbol,
                text: $model.amount,
                mono: true,
                keyboard: .decimalPad
            )
            PillButton(model.unshields ? PrivacyCopy.unshieldReview : SendCopy.reviewLabel) { model.begin() }
                .disabled(model.amount.isEmpty || model.recipient.isEmpty)
        }
    }
}

/// The frozen review: the parties, the amount, the movement for an unshield, the fee the relay
/// withdraws from the private balance, what the route makes public, the note, then Confirm.
/// Send's pending receipt for a relayed private write (spend, or a sponsored shield): the relay
/// answered with a hash and Activity settles it.
struct Strk20SubmittedView: View {
    @Environment(\.skin) private var skin
    let hash: String
    let viewActivity: () -> Void
    let leave: () -> Void

    var body: some View {
        SendOutcomeLayout(
            icon: .refresh,
            tint: skin.accent,
            kicker: SendCopy.pendingKicker,
            title: SendCopy.pendingTitle,
            message: SendCopy.pendingBody,
            hash: hash
        ) {
            PillButton(SendCopy.viewActivity, icon: .activity, action: viewActivity)
            PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
        }
    }
}

struct SpendReviewCard: View {
    @Environment(\.skin) private var skin
    let review: Strk20SpendReview
    /// This account, the "From" row.
    let sender: String
    /// The review's kind is an unshield back to this account: Unshield's copy, else Send's.
    let unshields: Bool
    /// The confirm control's verb when it does not send at once (a multisig's review signs it).
    var confirmLabel: String?
    let edit: () -> Void
    let confirm: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.SendReview.stackGap) {
            PrivacyHeading(title: unshields ? PrivacyCopy.unshieldReviewTitle : SendCopy.titleReview)
            SendReceipt(rows: rows)
            Eyebrow(text: PrivacyCopy.reviewCost)
            SendReceipt(rows: [.init(PrivacyCopy.feeFromPrivate, "\(review.feeAmount) \(review.feeSymbol)")])
            Eyebrow(text: PrivacyCopy.reviewVisibility)
            Text(review.withdrawalIsPublic ? PrivacyCopy.visibilityUnshield : PrivacyCopy.visibilityPrivateSend)
                .brambleText(BrambleTypeScale.caption)
                .foregroundStyle(skin.muted)
            Text(unshields ? PrivacyCopy.unshieldNote : PrivacyCopy.sendNote)
                .brambleText(BrambleTypeScale.caption)
                .foregroundStyle(skin.muted)
            PillButton(
                confirmLabel ?? (unshields ? PrivacyCopy.unshieldConfirm : SendCopy.confirmLabel),
                wrapsTitle: true,
                action: confirm
            )
            PillButton(SendCopy.back, kind: .secondary, action: edit)
        }
    }

    private var rows: [SendReceipt.Row] {
        var parties = [
            SendReceipt.Row(SendCopy.fromRowLabel, sender),
            SendReceipt.Row(unshields ? PrivacyCopy.reviewAccount : SendCopy.toRowLabel, review.recipient),
            SendReceipt.Row(PrivacyCopy.reviewAmount, "\(review.amount) \(review.tokenSymbol)")
        ]
        if unshields {
            let movement = "\(PrivacyCopy.bucketPrivate) → \(PrivacyCopy.bucketPublic)"
            parties.append(.init(PrivacyCopy.reviewMovement, movement))
        }
        return parties
    }
}
