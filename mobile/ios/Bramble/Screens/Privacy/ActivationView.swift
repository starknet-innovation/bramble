import BrambleCore
import SwiftUI

/// Activation's stages (`privacy-views.ts`): the proving wait, the activate review, the working
/// wait, and the outcome. Copy is the extension's, byte for byte (`PrivacyCopy`).
struct ActivationView: View {
    @Environment(\.skin) private var skin
    let model: Strk20Activation
    let leave: () -> Void
    let viewActivity: () -> Void

    var body: some View {
        switch model.stage {
        case .proving:
            proving

        case let .review(review):
            ActivationReviewView(review: review) { Task { await model.confirm() } }

        case .working:
            working

        case .success:
            SendOutcomeLayout(
                icon: .check,
                tint: skin.positive,
                title: PrivacyCopy.successTitle,
                message: PrivacyCopy.successBody.replacingOccurrences(of: "{symbol}", with: "STRK")
            ) {
                PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
                PillButton(PrivacyCopy.actionViewActivity, kind: .secondary, icon: .activity, action: viewActivity)
            }

        case let .failure(message, unknown, retry):
            SendOutcomeLayout(
                icon: .alert,
                tint: unknown ? skin.warning : skin.danger,
                title: unknown ? PrivacyCopy.failureStatusUnknown : PrivacyCopy.failureNotCompleted,
                message: message,
                copyMessageLabel: PrivacyCopy.failureCopyDetails
            ) {
                if unknown {
                    PillButton(PrivacyCopy.actionViewActivity, icon: .activity, action: viewActivity)
                } else if retry {
                    Text(PrivacyCopy.failureNoRetry)
                        .brambleText(BrambleTypeScale.label)
                        .foregroundStyle(skin.muted)
                        .multilineTextAlignment(.center)
                    PillButton(PrivacyCopy.retry) { model.begin() }
                }
                PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
            }
        }
    }

    private var proving: some View {
        VStack(spacing: BrambleSpace.lg) {
            ProgressView().controlSize(.large)
            PrivacyHeading(title: PrivacyCopy.provingTitle, text: PrivacyCopy.provingBody)
            PrivacyTaskList(tasks: [
                (PrivacyCopy.preparingTask1, .done),
                (PrivacyCopy.preparingTask2, .active),
                (PrivacyCopy.preparingTask3, .pending),
                (PrivacyCopy.preparingTask4, .pending)
            ])
            liveness(hint: PrivacyCopy.provingHint)
            PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
        }
    }

    private var working: some View {
        VStack(spacing: BrambleSpace.lg) {
            ProgressView().controlSize(.large)
            PrivacyHeading(title: PrivacyCopy.workingTitle, text: PrivacyCopy.workingBody)
            PrivacyTaskList(tasks: [
                (PrivacyCopy.taskReviewComplete, .done),
                (PrivacyCopy.taskGenerateAndAuthorize, .active),
                (PrivacyCopy.preparingTask4, .pending),
                (PrivacyCopy.taskDiscoverBalance, .pending)
            ])
            Text(PrivacyCopy.provingHint).brambleText(BrambleTypeScale.label).foregroundStyle(skin.muted)
        }
    }

    /// `privacyLivenessText`: the phase and elapsed time once the core reports one, then the hint.
    private func liveness(hint: String) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            Text(Self.liveness(model.progress, elapsed: context.date.timeIntervalSince(model.started), hint: hint))
                .brambleText(BrambleTypeScale.label)
                .foregroundStyle(skin.muted)
                .multilineTextAlignment(.center)
        }
    }

    static func liveness(_ progress: Strk20Progress?, elapsed: TimeInterval, hint: String) -> String {
        guard let progress else { return hint }
        let line = PrivacyCopy.liveness
            .replacingOccurrences(of: "{progress}", with: progressText(progress, elapsed: elapsed))
        return line.replacingOccurrences(of: "{hint}", with: hint)
    }

    /// `preparationProgressText`, e.g. "Proving (attempt 2 of 3) · 1 min 12 s".
    static func progressText(_ progress: Strk20Progress, elapsed: TimeInterval) -> String {
        let phase = switch progress.phase {
        case .waitingForPoolMaturity:
            PrivacyCopy.phaseWaitingPoolMaturity

        case .buildingProofRequest:
            PrivacyCopy.phaseBuildingProofRequest

        case .proving:
            PrivacyCopy.phaseProving

        case .relayingPrivately:
            PrivacyCopy.phaseRelayingPrivately
        }
        let seconds = max(0, Int(elapsed))
        let minute = 60
        let time = seconds < minute
            ? PrivacyCopy.progressSeconds.replacingOccurrences(of: "{seconds}", with: "\(seconds)")
            : PrivacyCopy.progressMinutes
                .replacingOccurrences(of: "{minutes}", with: "\(seconds / minute)")
                .replacingOccurrences(of: "{seconds}", with: "\(seconds % minute)")
        let template = progress.attempts > 1 ? PrivacyCopy.progressLineAttempt : PrivacyCopy.progressLine
        return template
            .replacingOccurrences(of: "{phase}", with: phase)
            .replacingOccurrences(of: "{attempt}", with: "\(progress.attempt)")
            .replacingOccurrences(of: "{attempts}", with: "\(progress.attempts)")
            .replacingOccurrences(of: "{elapsed}", with: time)
    }
}

/// `preparationDetails`: the decision head, what will happen, the public-registration panel,
/// the Cost receipt, Technical details, then the confirm control.
private struct ActivationReviewView: View {
    @Environment(\.skin) private var skin
    @State private var technicalOpen = false
    let review: ActivationReview
    let confirm: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.SendReview.stackGap) {
            HStack(spacing: BrambleSpace.md) {
                Medallion(icon: .shield)
                VStack(alignment: .leading, spacing: BrambleSpace.xs) {
                    Eyebrow(text: PrivacyCopy.reviewReviewedIntent)
                    Text(PrivacyCopy.reviewActivate)
                        .brambleText(BrambleTypeScale.title, weight: BrambleWeight.bold)
                        .accessibilityAddTraits(.isHeader)
                }
            }
            VStack(alignment: .leading, spacing: BrambleSpace.xs) {
                Eyebrow(text: PrivacyCopy.reviewWhatWillHappen)
                Text(review.poolFee == nil ? PrivacyCopy.reviewOutcome : PrivacyCopy.reviewOutcomeWithPoolFee)
                    .brambleText(BrambleTypeScale.body)
            }
            Text(PrivacyCopy.reviewRegistrationPublic)
                .brambleText(BrambleTypeScale.caption)
                .foregroundStyle(skin.muted)
                .padding(BrambleMetrics.SendReview.feeLayerPadding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(skin.panel, in: RoundedRectangle(cornerRadius: BrambleMetrics.SendReview.feeLayerRadius))
            Eyebrow(text: PrivacyCopy.reviewCost)
            SendReceipt(rows: cost)
            Disclosure(title: PrivacyCopy.reviewTechnical, isOpen: $technicalOpen) {
                VStack(alignment: .leading, spacing: BrambleSpace.sm) {
                    SendReceipt(rows: technical)
                    Text(review.summary).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
                }
            }
            PillButton(PrivacyCopy.reviewActivate, icon: .shield, wrapsTitle: true, action: confirm)
                .disabled(!review.canConfirm)
        }
    }

    private var cost: [SendReceipt.Row] {
        var rows = [SendReceipt.Row(PrivacyCopy.reviewMaxFee, review.maxFee ?? PrivacyCopy.reviewUnavailable)]
        if let poolFee = review.poolFee {
            rows.append(.init(
                PrivacyCopy.reviewPoolFee,
                PrivacyCopy.reviewPoolFeeValue.replacingOccurrences(of: "{amount}", with: poolFee)
            ))
        }
        rows.append(.init(PrivacyCopy.reviewSubmission, PrivacyCopy.reviewPublicAccountTransaction))
        return rows
    }

    private var technical: [SendReceipt.Row] {
        var rows = [SendReceipt.Row(PrivacyCopy.reviewNetwork, review.network)]
        if let pool = review.pool { rows.append(.init(PrivacyCopy.reviewPool, shortAddress(pool), mono: true)) }
        return rows
    }
}

/// A privacy wait's heading over its body.
struct PrivacyHeading: View {
    @Environment(\.skin) private var skin
    let title: String
    var text: String?

    private static let bodyMaxWidth: CGFloat = 320

    var body: some View {
        VStack(spacing: BrambleSpace.sm) {
            Text(title)
                .brambleText(
                    BrambleTypeScale.title.sized(BrambleMetrics.H2.size),
                    weight: BrambleMetrics.H2.weight,
                    tracking: BrambleMetrics.H2.tracking
                )
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            if let text {
                Text(text)
                    .brambleText(BrambleTypeScale.body)
                    .foregroundStyle(skin.muted)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: Self.bodyMaxWidth)
            }
        }
    }
}

/// `.privacy-task-list`: done, active and pending steps.
struct PrivacyTaskList: View {
    enum State { case done, active, pending }

    @Environment(\.skin) private var skin
    let tasks: [(String, State)]

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            ForEach(Array(tasks.enumerated()), id: \.offset) { _, task in
                let lit = task.1 != .pending
                HStack(spacing: BrambleSpace.md) {
                    Circle()
                        .fill(lit ? skin.text : skin.elevated)
                        .frame(width: BrambleSpace.md, height: BrambleSpace.md)
                    Text(task.0)
                        .fontWeight(task.1 == .active ? .medium : .regular)
                        .foregroundStyle(lit ? skin.text : skin.muted)
                }
                .brambleText(BrambleTypeScale.body)
                .frame(minHeight: BrambleControl.hit)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
