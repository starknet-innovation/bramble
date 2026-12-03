import BrambleCore
import SwiftUI

/// "Unlock private transactions" (the extension's `privacy-unlock.ts`, mc-wallet 668). Private
/// actions on this account pause while an earlier private transaction's outcome is unknown, because
/// proving over it could double a send. This screen clears that pause on purpose, after saying the
/// earlier transaction could still go through. One core call (`unlockStrk20PendingWrite`); a
/// refusal (a live proof or send, a lock) is a toast and leaves the pause.
struct PrivacyUnlockView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var result: String?

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.md) {
            FlowHeader(title: PrivacyCopy.unlockTitle, network: store.networkLabel) { dismiss() }
            Text(PrivacyCopy.unlockBody).brambleText(BrambleTypeScale.body)
            Callout(icon: .alert, title: PrivacyCopy.unlockRiskTitle, message: PrivacyCopy.unlockRisk, role: .alert)
            PillButton(PrivacyCopy.unlockConfirm, kind: .danger, action: unlock)
                .accessibilityIdentifier("privacy-unlock-confirm")
            if let result {
                Text(result)
                    .brambleText(BrambleTypeScale.body)
                    .accessibilityAddTraits(.updatesFrequently)
                    .accessibilityIdentifier("privacy-unlock-result")
            }
            Spacer()
        }
        .padding(BrambleMetrics.Screen.shellPadding)
    }

    private func unlock() {
        do {
            result = try store.unlockPendingPrivateWrite() ? PrivacyCopy.unlockDone : PrivacyCopy.unlockNone
        } catch let error as Strk20ProofError {
            let failed = PrivacyCopy.unlockFailed
            store.toast = Strk20Activation.raw(error).map { FriendlyError.message($0, context: failed) } ?? failed
        } catch {
            store.toast = PrivacyCopy.unlockFailed
        }
    }
}
