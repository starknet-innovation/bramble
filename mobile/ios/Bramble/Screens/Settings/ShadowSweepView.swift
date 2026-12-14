import BrambleCore
import SwiftUI

/// One scope's Check balances answer (the extension's `scopeCard` results): each listed shadow
/// account as `#nonce address`, "Not deployed" where it is not, its tracked balances or "No tracked
/// tokens", and Sweep while it holds one and private sends are on; then the recorded nonces no
/// anonymizer window can list. A refusal is its friendly line.
struct ShadowBalancesList: View {
    @Environment(\.skin) private var skin
    let outcome: ShadowBalances.Outcome
    let canSweep: Bool
    let sweep: (String) -> Void

    var body: some View {
        switch outcome {
        case let .failed(error):
            Text(FriendlyError.message(error))
                .brambleText(BrambleTypeScale.label)
                .foregroundStyle(skin.muted)

        case let .listed(balances):
            VStack(alignment: .leading, spacing: BrambleSpace.md) {
                ForEach(balances.accounts, id: \.nonce) { account in row(account) }
                if let unlisted = ShadowBalances.unlisted(balances) {
                    Text(unlisted)
                        .brambleText(BrambleTypeScale.label)
                        .foregroundStyle(skin.muted)
                }
            }
        }
    }

    private func row(_ account: Strk20ShadowAccountEntry) -> some View {
        VStack(alignment: .leading, spacing: BrambleSpace.xxs) {
            VStack(alignment: .leading, spacing: BrambleSpace.xxs) {
                HStack(spacing: BrambleSpace.xs) {
                    Text(ShadowBalances.label(account.nonce))
                        .brambleText(BrambleTypeScale.label, weight: BrambleWeight.semibold)
                    if !account.deployed {
                        Text(DappCopy.shadowAccountsUndeployed)
                            .brambleText(BrambleTypeScale.label)
                            .foregroundStyle(skin.muted)
                    }
                }
                .foregroundStyle(skin.text)
                Text(account.address)
                    .brambleText(BrambleTypeScale.mono, mono: true)
                    .foregroundStyle(skin.muted)
                    .textSelection(.enabled)
                Text(ShadowBalances.holdings(account))
                    .brambleText(BrambleTypeScale.label)
                    .foregroundStyle(skin.muted)
            }
            .accessibilityElement(children: .combine)
            if canSweep, !account.balances.isEmpty {
                PillButton(DappCopy.shadowAccountsSweep, kind: .secondary, small: true) { sweep(account.nonce) }
            }
        }
    }
}

extension Strk20Sweep: Identifiable {}

/// A shadow account's sweep: the preparing wait, the extension's review sentences and "Confirm
/// sweep", the working wait, then the relay's answer. An unknown outcome points at Activity; the
/// Settings unlock ("Unlock private transactions") handles a write that never settles.
struct ShadowSweepView: View {
    @Environment(\.skin) private var skin
    let model: Strk20Sweep
    let viewActivity: () -> Void
    let leave: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
                FlowHeader(title: DappCopy.shadowAccountsSweep, back: leave)
                content
            }
            .padding(BrambleMetrics.Screen.shellPadding)
        }
        .background(skin.bg.ignoresSafeArea())
        .onDisappear { model.close() }
    }

    @ViewBuilder private var content: some View {
        switch model.stage {
        case .proving:
            VStack(spacing: BrambleSpace.lg) {
                ProgressView().controlSize(.large)
                PrivacyHeading(title: SendCopy.preparing)
            }
            .frame(maxWidth: .infinity)

        case let .review(lines):
            VStack(alignment: .leading, spacing: BrambleSpace.sm) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in StatusLine(text: line) }
            }
            HStack(spacing: BrambleSpace.sm) {
                PillButton(DappCopy.signDeny, kind: .secondary, action: leave)
                PillButton(DappCopy.shadowAccountsConfirmSweep, icon: .check) { model.submit() }
            }

        case .working:
            VStack(spacing: BrambleSpace.lg) {
                ProgressView().controlSize(.large)
                PrivacyHeading(title: SendCopy.titleConfirming)
            }
            .frame(maxWidth: .infinity)

        case let .submitted(hash):
            SendOutcomeLayout(
                icon: .refresh,
                tint: skin.accent,
                kicker: SendCopy.pendingKicker,
                title: DappCopy.shadowAccountsSweepSent,
                message: nil,
                hash: hash
            ) {
                PillButton(SendCopy.viewActivity, icon: .activity, action: viewActivity)
                PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
            }

        case let .failure(message, unknown):
            SendOutcomeLayout(
                icon: .alert,
                tint: unknown ? skin.warning : skin.danger,
                title: unknown ? PrivacyCopy.failureStatusUnknown : PrivacyCopy.sendFailed,
                message: message,
                copyMessageLabel: PrivacyCopy.failureCopyDetails
            ) {
                if unknown { PillButton(PrivacyCopy.actionViewActivity, icon: .activity, action: viewActivity) }
                PillButton(PrivacyCopy.backToWallet, kind: .secondary, action: leave)
            }
        }
    }
}
