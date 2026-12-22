import BrambleCore
import SwiftUI

/// One public signer identity chosen for a multisig (`MultisigParticipant`).
struct MultisigParticipant: Hashable, Identifiable {
    let publicKeyX: String
    let label: String
    let source: String
    var address: String?
    var id: String { publicKeyX }
    /// "Ready account · Key 0x1234…abcd" under the name (`selectedSignerRow`).
    var sourceLine: String {
        let key = MultisigSetupCopy.participantKey.replacingOccurrences(of: "{key}", with: shortAddress(publicKeyX))
        return "\(source) · \(key)"
    }
}

/// `multisigParticipantScreen` (`journeys/multisig/multisig-participant.ts`): known participants
/// from this wallet and the address book, a shared public key, or a full wallet card, which is
/// also saved as a contact so its coordination key is trusted. "Address" (look up a key on
/// chain, `getMultisigSignerAccount`) is not offered: wallet-core v0.12.0 exports no pinned-block
/// signer-key read, and the host does not make that trust decision itself.
struct ParticipantPickerView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    let known: [MultisigParticipant]
    /// Returns an error message when the participant cannot be added.
    let select: (MultisigParticipant) -> String?
    /// Takes back a selection `select` made, when the contact save after it is refused.
    let unselect: (MultisigParticipant) -> Void
    let close: () -> Void
    @State private var method = Method.publicKey
    @State private var publicKey = ""
    @State private var name = ""
    @State private var card = ""
    @State private var result: String?
    @State private var busy = false
    @State private var knownOpen = false

    /// The extension's methods are Address (its default), Public key and Wallet card. Address joins
    /// as the first case, and the default, once the core exports the `getMultisigSignerAccount` port;
    /// its copy (`participantAddressLabel`, `participantAddressHint`) is already generated.
    enum Method: Hashable { case publicKey, walletCard }

    private enum Layout {
        static let headingTextSpacing: CGFloat = 2
    }

    /// The longest participant name a wallet card may be saved under, in characters.
    private static let maxNameLength = 64

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
            header
            if !known.isEmpty {
                knownParticipants
            }
            Text(known.isEmpty ? MultisigSetupCopy.participantDetails : MultisigSetupCopy.participantSomeoneElse)
                .brambleText(BrambleTypeScale.title, weight: BrambleWeight.bold)
            SegmentedControl(
                options: [
                    (MultisigSetupCopy.participantPublicKey, Method.publicKey),
                    (MultisigSetupCopy.participantWalletCard, Method.walletCard)
                ],
                selection: $method
            )
            .accessibilityElement(children: .contain)
            .accessibilityLabel(MultisigSetupCopy.participantMethodType)
            .onChange(of: method) { _, _ in result = nil }
            methodFields
            StatusLine(text: result, tone: .danger)
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: BrambleSpace.sm) {
            IconButton(icon: .chevronLeft, label: MultisigSetupCopy.participantBack, tint: skin.muted, action: close)
            VStack(alignment: .leading, spacing: Layout.headingTextSpacing) {
                Text(MultisigSetupCopy.signersAddParticipant).brambleText(
                    BrambleTypeScale.title.sized(BrambleMetrics.H2.size),
                    weight: BrambleMetrics.H2.weight,
                    tracking: BrambleMetrics.H2.tracking
                )
                Text(MultisigSetupCopy.participantLede)
                    .brambleText(BrambleTypeScale.caption)
                    .foregroundStyle(skin.muted)
            }
        }
    }

    private var knownParticipants: some View {
        Disclosure(
            title: MultisigSetupCopy.participantChooseKnown,
            summary: MultisigSetupCopy.participantKnownCount
                .replacingOccurrences(of: "{count}", with: String(known.count)),
            isOpen: $knownOpen
        ) {
            ForEach(known) { option in
                Button { finish(option) } label: { knownRow(option) }.buttonStyle(.plain)
                    .accessibilityLabel(option.label)
            }
        }
    }

    @ViewBuilder private var methodFields: some View {
        switch method {
        case .publicKey:
            BrambleField(
                label: MultisigSetupCopy.participantKeyLabel,
                placeholder: "0x…",
                text: $publicKey,
                mono: true,
                hint: MultisigSetupCopy.participantKeyHint
            )
            PillButton(MultisigSetupCopy.participantAddKey) { addPublicKey() }

        case .walletCard:
            BrambleField(
                label: MultisigSetupCopy.participantName,
                placeholder: MultisigSetupCopy.participantNamePlaceholder,
                text: $name
            )
            BrambleTextArea(
                label: MultisigSetupCopy.participantSharedCard,
                placeholder: "mcw:contact:1:…",
                text: $card,
                hint: MultisigSetupCopy.participantCardHint
            )
            PillButton(MultisigSetupCopy.participantAddFullContact, busy: busy) { addCard() }
        }
    }

    private func knownRow(_ option: MultisigParticipant) -> some View {
        HStack(spacing: BrambleSpace.sm) {
            AccountAvatarView(address: option.address ?? option.publicKeyX)
            VStack(alignment: .leading, spacing: Layout.headingTextSpacing) {
                Text(option.label)
                    .brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                    .foregroundStyle(skin.text)
                if let address = option.address {
                    Text(shortAddress(address))
                        .brambleText(BrambleTypeScale.mono, mono: true)
                        .foregroundStyle(skin.muted)
                }
                Text(option.sourceLine)
                    .brambleText(BrambleTypeScale.caption)
                    .foregroundStyle(skin.muted)
            }
            Spacer(minLength: 0)
            BrambleIcon(.plus).foregroundStyle(skin.muted)
        }
        .frame(minHeight: BrambleSize.row)
    }

    private func finish(_ participant: MultisigParticipant) {
        if let error = select(participant) {
            result = error
            return
        }
        close()
    }

    private func addPublicKey() {
        let key = publicKey.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let config = ArgentMultisigConfig(threshold: 1, signerPublicKeys: [key])
        guard let canonical = try? argentMultisigNormalize(config: config).signerPublicKeys.first else {
            result = MultisigSetupCopy.participantInvalidKey
            return
        }
        finish(
            MultisigParticipant(
                publicKeyX: canonical,
                label: MultisigSetupCopy.participantSignerLabel
                    .replacingOccurrences(of: "{key}", with: shortAddress(canonical)),
                source: MultisigSetupCopy.participantSharedKey
            )
        )
    }

    private func addCard() {
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let parsed = walletContactCardParse(
            text: card.trimmingCharacters(in: .whitespacesAndNewlines),
            network: store.network
        )
        guard case .valid(let contact) = parsed else {
            if case .otherNetwork = parsed {
                result = MultisigSetupCopy.participantOtherNetwork
            } else {
                result = MultisigSetupCopy.participantInvalidCard
            }
            return
        }
        guard let key = contact.publicKeyX, let nostr = contact.nostrPublicKey else {
            result = MultisigSetupCopy.participantAskFullCard
            return
        }
        guard (1...Self.maxNameLength).contains(label.count) else {
            result = MultisigSetupCopy.participantNameLength
            return
        }
        let participant = MultisigParticipant(
            publicKeyX: key,
            label: label,
            source: MultisigSetupCopy.participantWalletCard,
            address: contact.address
        )
        if let error = select(participant) {
            result = error
            return
        }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await store.coordination.saveContact(
                    label: label,
                    address: contact.address,
                    publicKeyX: key,
                    nostrPublicKey: nostr
                )
                close()
            } catch {
                // Otherwise the card's keys would join the signers while the screen reports the refusal.
                unselect(participant)
                result = describe(error)
            }
        }
    }
}
