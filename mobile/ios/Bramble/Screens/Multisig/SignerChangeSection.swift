import BrambleCore
import SwiftUI

/// `configReviewView`: the signer change an intent's one call makes, decoded by the core against
/// the multisig's stored configuration (`MultisigIntent.change`): threshold before and after, the
/// current signers, the exact additions and removals, and the resulting signers. Every key copies
/// whole, so a co-signer can check the key they were told against the one being signed.
struct SignerChangeSection: View {
    @Environment(\.skin) private var skin
    let intent: MultisigIntent
    let change: ConfigChange
    let next: ArgentMultisigConfig
    /// The stored signer keys the change was decoded against.
    let current: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            Eyebrow(text: MultisigCopy.changeLabel)
            line(MultisigTxText.changeThreshold(intent, current: current.count, next: next))
            line(MultisigCopy.changeCurrent)
            keys(current)
            line(MultisigCopy.changeExact)
            ForEach(MultisigTxText.changeLines(change), id: \.key) { change in
                HStack(spacing: BrambleSpace.xs) {
                    Text(change.text).brambleText(BrambleTypeScale.caption, mono: true).foregroundStyle(skin.text)
                    Spacer(minLength: 0)
                    CopyButton(value: change.key, label: change.copyLabel)
                }
            }
            line(MultisigTxText.resultingThreshold(next))
            line(MultisigCopy.changeResultingSigners)
            keys(next.signerPublicKeys)
        }
        .accessibilityIdentifier("multisig-signer-change")
    }

    private func line(_ text: String) -> some View {
        Text(text).brambleText(BrambleTypeScale.caption, weight: BrambleWeight.semibold).foregroundStyle(skin.text)
    }

    private func keys(_ keys: [String]) -> some View {
        ForEach(Array(keys.enumerated()), id: \.offset) { index, key in
            KeyValueRow(label: "\(index + 1)", value: key, copyLabel: MultisigCopy.changeCopyKey)
        }
    }
}

/// "Add a co-signer signature" (`collaborationTools`' signature form): paste one signature
/// fragment a signer returned; the core verifies it before it counts toward the threshold.
struct SignaturePasteSection: View {
    let busy: Bool
    let add: (String) -> Void
    @State private var open = false
    @State private var text = ""

    var body: some View {
        Disclosure(title: MultisigCopy.collabAddTitle, isOpen: $open) {
            BrambleTextArea(
                label: MultisigCopy.collabFragment,
                placeholder: #"{"publicKey":"0x…","r":"0x…","s":"0x…"}"#,
                text: $text,
                hint: MultisigCopy.collabAddHint
            )
            .accessibilityIdentifier("multisig-signature-fragment")
            PillButton(MultisigCopy.collabVerifyAdd, kind: .secondary, busy: busy) { add(text) }
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }
}
