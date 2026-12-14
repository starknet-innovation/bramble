import BrambleCore
import Foundation
import SwiftUI

/// `readOnlyNotice` (`recovery-view.ts`): the read-only flag under Home's total. Advisory, as the
/// extension's: the send plan enforces. A phrase-recoverable account (Braavos 2FA, Ready
/// guardian) adds where its removal stands and the one action it allows; a Ledger account is told
/// recovery is unavailable. Every instant is one the chain reported; nothing here reads a clock.
enum RecoveryNotice {
    struct Content: Equatable {
        let icon: BrambleIconName
        /// "Not deployed" or "Read only".
        let title: String
        let detail: String?
        /// "Recover account" or "Complete recovery"; nil when nothing can be done here.
        let action: String?
    }

    /// The flag for `verdict`, or nil when the account signs (or the verdict is unknown).
    static func content(verdict: Signability?, ledger: Bool) -> Content? {
        guard let verdict, verdict.readOnly else { return nil }
        // Not read only for long: it signs once deployed, which is its own reviewed step.
        if verdict.reason == .undeployed {
            return Content(
                icon: .rocket,
                title: RecoveryCopy.notDeployed,
                detail: RecoveryCopy.undeployedBraavos,
                action: nil
            )
        }
        let (detail, action) = body(verdict, ledger: ledger)
        return Content(icon: .eye, title: RecoveryCopy.readOnly, detail: detail, action: action)
    }

    /// The flag's line and action, in `readOnlyNotice`'s branch order.
    private static func body(_ verdict: Signability, ledger: Bool) -> (String?, String?) {
        let argent = verdict.reason == .guardian
        let recoverable = argent || verdict.reason == .strongSigner
        if recoverable, ledger {
            return (argent ? RecoveryCopy.ledgerGuardian : RecoveryCopy.ledgerTwoFactor, nil)
        }
        if argent { return guardianBody(verdict.recovery) }
        if let pendingUntil = verdict.recovery?.pendingUntil {
            return (at(RecoveryCopy.braavosPending, pendingUntil), nil)
        }
        return (nil, recoverable && verdict.recovery?.stage == nil ? RecoveryCopy.recover : nil)
    }

    /// A Ready guardian's line and action by its removal's stage.
    private static func guardianBody(_ state: RecoveryState?) -> (String?, String?) {
        let expiresAt = state?.expiresAt
        switch state?.stage {
        case .backupGuardian:
            return (RecoveryCopy.backupPresent, nil)

        case .backupUnknown:
            return (RecoveryCopy.backupUnknown, nil)

        case .ready where expiresAt != nil:
            return (at(RecoveryCopy.readyToComplete, expiresAt ?? 0), RecoveryCopy.completeRecovery)

        case .expired where expiresAt != nil:
            return (at(RecoveryCopy.expired, expiresAt ?? 0), RecoveryCopy.recover)

        case .ownerEscape:
            return (RecoveryCopy.ownerEscape, RecoveryCopy.recover)

        case .guardianChange:
            return (RecoveryCopy.guardianChange, RecoveryCopy.recover)

        default:
            if let from = state?.pendingUntil, let until = expiresAt {
                let window = ["from": RecoveryInstant.format(from), "until": RecoveryInstant.format(until)]
                return (StakingText.fill(RecoveryCopy.guardianPending, window), nil)
            }
            return (nil, state?.stage == nil ? RecoveryCopy.recover : nil)
        }
    }

    /// The step the flag's action starts, from the latest verdict only: a ready guardian escape
    /// completes, any other guardian state starts one, and a 2FA signer is removed. Nil when the
    /// flag offers no action (never for a Ledger account).
    static func step(verdict: Signability?, ledger: Bool) -> RecoveryStep? {
        guard content(verdict: verdict, ledger: ledger)?.action != nil, let verdict else { return nil }
        switch verdict.reason {
        case .guardian:
            return verdict.recovery?.stage == .ready ? .guardianComplete : .guardianStart

        case .strongSigner:
            return .twoFactor

        default:
            return nil
        }
    }

    private static func at(_ template: String, _ epochSeconds: UInt64) -> String {
        StakingText.fill(template, ["at": RecoveryInstant.format(epochSeconds)])
    }
}

/// `recoveryConfirmCopy`: the confirmation's sentences, per step. Consent copy: it states what the
/// account contract will do, when, who can still cancel, and the most the submission may spend.
struct RecoveryConfirmCopy: Equatable {
    let title: String
    /// `review.recovery.replaces`, shown as an alert, when starting cancels a pending change.
    let warning: String?
    let lines: [String]
    let confirm: String

    /// STRK's decimals, the scale of a FRI amount.
    private static let friDecimals: UInt8 = 18
    /// `formatFri` keeps at most six fraction digits.
    private static let friFractionDigits: UInt8 = 6

    static func make(review: RecoveryReview) -> Self {
        let fee = StakingText.fill(RecoveryCopy.maxFee, ["fee": strk(fri: review.maxFee)])
        let readyAt = RecoveryInstant.format(review.readyAt)
        switch review.step {
        case .twoFactor:
            return Self(
                title: RecoveryCopy.braavosTitle,
                warning: nil,
                lines: [
                    RecoveryCopy.braavosConsequence,
                    StakingText.fill(RecoveryCopy.braavosTiming, ["at": readyAt]),
                    fee
                ],
                confirm: RecoveryCopy.braavosConfirm
            )

        case .guardianComplete:
            return Self(
                title: RecoveryCopy.completeTitle,
                warning: nil,
                lines: [RecoveryCopy.completeConsequence, fee],
                confirm: RecoveryCopy.completeConfirm
            )

        case .guardianStart:
            let timing = review.expiresAt.map { until in
                StakingText.fill(
                    RecoveryCopy.startTimingWindow,
                    ["from": readyAt, "until": RecoveryInstant.format(until)]
                )
            } ?? StakingText.fill(RecoveryCopy.startTiming, ["at": readyAt])
            let change = review.replaces.map { replaced in
                replaced == .ownerEscape ? RecoveryCopy.ownerEscape : RecoveryCopy.guardianChange
            }
            return Self(
                title: RecoveryCopy.startTitle,
                warning: change.map { StakingText.fill(RecoveryCopy.replaces, ["change": $0]) },
                lines: [RecoveryCopy.startConsequence, timing, RecoveryCopy.readyCancel, fee],
                confirm: RecoveryCopy.startConfirm
            )
        }
    }

    /// `formatFri`: base-10 FRI as STRK, truncated to six fraction digits with trailing zeros
    /// dropped; the raw text when it is not an amount.
    static func strk(fri: String) -> String {
        let text = try? formatTokenAmount(raw: fri, decimals: friDecimals, maxFraction: friFractionDigits)
        guard let text else { return fri }
        return "\(text) STRK"
    }
}

/// `formatUtcInstant`: a unix-seconds instant as "DD/MM/YY at HHhMM UTC", minutes floored.
enum RecoveryInstant {
    private static let date = formatter("dd/MM/yy")
    private static let time = formatter("HH'h'mm")

    static func format(_ epochSeconds: UInt64) -> String {
        let instant = Date(timeIntervalSince1970: TimeInterval(epochSeconds))
        let parts = ["date": date.string(from: instant), "time": time.string(from: instant)]
        return StakingText.fill(RecoveryCopy.instant, parts)
    }

    private static func formatter(_ pattern: String) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = pattern
        return formatter
    }
}

/// The flag on Home, and its confirmation in place of the flag's body while armed (Cancel and a
/// danger confirm). The action is the store's `recovery`, so a submission outlives Home; Home
/// drops an armed one (`RecoveryNoticeView.drop`) on any change of account, network or verdict,
/// and when Home goes away: this view is empty whenever the account signs, so it cannot watch for
/// those itself.
struct RecoveryNoticeView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin

    private var model: RecoveryFlowModel? { store.recovery }

    var body: some View {
        let ledger = store.activeRecord?.ledger == true
        if let content = RecoveryNotice.content(verdict: store.activeSignability, ledger: ledger) {
            if case let .armed(review) = model?.stage {
                confirmation(RecoveryConfirmCopy.make(review: review))
            } else if let action = content.action {
                Callout(
                    icon: content.icon,
                    title: content.title,
                    message: content.detail,
                    action: (action, recover)
                )
                .disabled(model?.stage == .reviewing || model?.stage == .submitting)
            } else {
                Callout(icon: content.icon, title: content.title, message: content.detail)
            }
        }
    }

    private func confirmation(_ copy: RecoveryConfirmCopy) -> some View {
        let metrics = BrambleMetrics.Callout.self
        return VStack(alignment: .leading, spacing: metrics.gap) {
            Text(copy.title)
                .brambleText(BrambleTypeScale.body.sized(metrics.titleSize), weight: BrambleWeight.bold)
                .accessibilityAddTraits(.isHeader)
            if let warning = copy.warning {
                Text(warning)
                    .brambleText(BrambleTypeScale.caption.sized(metrics.bodySize), weight: BrambleWeight.bold)
                    .foregroundStyle(skin.danger)
                    .onAppear { AccessibilityNotification.Announcement(warning).post() }
            }
            ForEach(copy.lines, id: \.self) { line in
                Text(line)
                    .brambleText(BrambleTypeScale.caption.sized(metrics.bodySize))
                    .foregroundStyle(skin.muted)
            }
            HStack(spacing: metrics.gap) {
                PillButton(RecoveryCopy.cancel, kind: .secondary, small: true) { model?.cancel() }
                PillButton(copy.confirm, kind: .danger, busy: model?.stage == .submitting, small: true) {
                    Task { await confirm() }
                }
            }
        }
        .padding(metrics.padding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(skin.panel, in: RoundedRectangle(cornerRadius: metrics.radius, style: .continuous))
    }

    private func recover() {
        model?.cancel()
        guard let next = store.makeRecoveryModel() else { return }
        store.recovery = next
        Task {
            if let failure = await next.review() { store.toast = failure }
        }
    }

    private func confirm() async {
        guard let model, let outcome = await model.confirm() else { return }
        if outcome.succeeded { store.notify(outcome.message) } else { store.toast = outcome.message }
        // Whatever happened, the confirmation is spent; re-read the chain's recovery state.
        await store.refreshSendState()
    }

    /// Closes an armed or reviewing `model`; a submission in flight is left to finish.
    static func drop(_ model: inout RecoveryFlowModel?) {
        model?.cancel()
        if model?.stage != .submitting { model = nil }
    }
}
