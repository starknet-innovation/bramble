import BrambleCore
import SwiftUI

/// A shield, self-paid or sponsored (the extension's Send in shield mode, `transfer-mode.ts`): the amount, the
/// proving wait, "Review shield", the working wait, then the receipt. Copy is the extension's.
struct Strk20ShieldView: View {
    @Environment(\.skin) private var skin
    @Bindable var model: Strk20Shield
    let leave: () -> Void
    let viewActivity: () -> Void

    var body: some View {
        switch model.stage {
        case .amount:
            VStack(alignment: .leading, spacing: BrambleSpace.lg) {
                BrambleField(
                    label: PrivacyCopy.shieldAmount,
                    placeholder: model.token.symbol,
                    text: $model.amount,
                    mono: true,
                    keyboard: .decimalPad
                )
                PillButton(PrivacyCopy.shieldReview, icon: .shield) { model.begin() }
                    .disabled(model.amount.isEmpty)
            }

        case .proving:
            VStack(spacing: BrambleSpace.lg) {
                ProgressView().controlSize(.large)
                PrivacyHeading(title: PrivacyCopy.shieldPreparing)
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(ActivationView.liveness(
                        model.progress,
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
            ShieldReviewCard(review: review, edit: model.edit) { Task { await model.confirm() } }

        case let .sponsoredReview(review):
            SponsoredShieldReviewCard(review: review, edit: model.edit) { Task { await model.confirm() } }

        case .working:
            VStack(spacing: BrambleSpace.lg) {
                ProgressView().controlSize(.large)
                PrivacyHeading(title: PrivacyCopy.shieldWorking)
            }

        case let .submitted(hash):
            // Send's pending receipt: the sponsor's relay answered with a hash; Activity settles it.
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

        case let .success(receipt):
            SendOutcomeLayout(icon: .check, tint: skin.positive, title: PrivacyCopy.shieldSuccess, message: receipt) {
                PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
                PillButton(PrivacyCopy.actionViewActivity, kind: .secondary, icon: .activity, action: viewActivity)
            }

        case let .failure(message, unknown, retry):
            SendOutcomeLayout(
                icon: .alert,
                tint: unknown ? skin.warning : skin.danger,
                title: unknown ? PrivacyCopy.failureStatusUnknown : PrivacyCopy.shieldFailed,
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
}

/// "Review shield": amount, the activation panel when this shield also registers, Cost (network
/// fee and pool fee), the review note, then "Confirm and shield".
private struct ShieldReviewCard: View {
    @Environment(\.skin) private var skin
    let review: Strk20ShieldReview
    let edit: () -> Void
    let confirm: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.SendReview.stackGap) {
            PrivacyHeading(title: PrivacyCopy.shieldReviewTitle)
            SendReceipt(rows: [.init(PrivacyCopy.reviewAmount, "\(review.amount) \(review.tokenSymbol)")])
            if review.activates {
                Text(PrivacyCopy.reviewRegistrationPublic)
                    .brambleText(BrambleTypeScale.caption)
                    .foregroundStyle(skin.muted)
            }
            Eyebrow(text: PrivacyCopy.reviewCost)
            SendReceipt(rows: cost)
            if SendReviewCopy.cost(review.transaction).shortfall {
                Text(SendCopy.shortfall).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.warning)
            }
            SendRisksPanel(messages: SendReviewCopy.risks(review.transaction))
            Text(PrivacyCopy.shieldNote).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            PillButton(PrivacyCopy.shieldConfirm, icon: .shield, wrapsTitle: true, action: confirm)
                .disabled(!review.transaction.canConfirm)
            PillButton(SendCopy.back, kind: .secondary, action: edit)
        }
    }

    private var cost: [SendReceipt.Row] {
        let maxFee = review.transaction.fee?.display ?? PrivacyCopy.reviewUnavailable
        var rows = [SendReceipt.Row(PrivacyCopy.reviewMaxFee, maxFee)]
        if let poolFee = Strk20Activation.strk(fri: review.poolFeeFri) {
            rows.append(.init(
                PrivacyCopy.reviewPoolFee,
                PrivacyCopy.reviewPoolFeeValue.replacingOccurrences(of: "{amount}", with: poolFee)
            ))
        }
        return rows
    }
}

/// The sponsored "Review shield" (`transfer-review-routes.ts`, `sponsoredFeeHtml`): the same card
/// with a Cost box that attributes every charge to the sponsor, so "free" never hides one.
private struct SponsoredShieldReviewCard: View {
    @Environment(\.skin) private var skin
    let review: Strk20SponsoredShieldReview
    let edit: () -> Void
    let confirm: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.SendReview.stackGap) {
            PrivacyHeading(title: PrivacyCopy.shieldReviewTitle)
            SendReceipt(rows: [.init(PrivacyCopy.reviewAmount, "\(review.amount) \(review.tokenSymbol)")])
            if review.activates {
                Text(PrivacyCopy.reviewRegistrationPublic)
                    .brambleText(BrambleTypeScale.caption)
                    .foregroundStyle(skin.muted)
            }
            Eyebrow(text: PrivacyCopy.reviewCost)
            SendReceipt(rows: cost)
            Text(PrivacyCopy.shieldNote).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            PillButton(PrivacyCopy.shieldConfirm, icon: .shield, wrapsTitle: true, action: confirm)
            PillButton(SendCopy.back, kind: .secondary, action: edit)
        }
    }

    private var cost: [SendReceipt.Row] {
        let paid = { (amount: String) in
            PrivacyCopy.feeAmountPaidBy
                .replacingOccurrences(of: "{amount}", with: amount)
                .replacingOccurrences(of: "{sponsor}", with: review.sponsor)
        }
        let fee = PrivacyCopy.feePaidBy.replacingOccurrences(of: "{sponsor}", with: review.sponsor)
        var rows = [SendReceipt.Row(PrivacyCopy.feeFee, fee)]
        if let pool = Strk20Activation.strk(fri: review.poolFeeFri) {
            rows.append(.init(PrivacyCopy.feePool, paid(pool)))
        }
        if let estimate = review.estimatedNetworkFeeFri.flatMap(Strk20Activation.strk(fri:)) {
            rows.append(.init(PrivacyCopy.feeEstimated, paid(estimate)))
        }
        return rows
    }
}
