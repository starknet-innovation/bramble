import BrambleCore
import SwiftUI

/// Which account sites see (wallet-core `docs/dapp-host.md`, "A presented multisig"): the active
/// account or one of this network's saved multisigs, as the extension's account drawer chooses it.
/// Shown only when there is a multisig to choose, or the saved choice cannot be opened; then sites
/// see no account until the person picks one, and picking the active account replaces the file.
/// After a change the open page hears `accountsChanged` (`DappRequestSink.present`).
struct PresentedAccountPicker: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    let sink: DappRequestSink

    var body: some View {
        // Only this network's: just after a switch the list can still hold the last network's.
        let multisigs = store.coordination.multisigs.filter { $0.network == store.network }
        let unreadable = sink.presented == .unreadable
        let loading = sink.presentedMultisigLoading(in: multisigs, network: store.network)
        if !multisigs.isEmpty || unreadable || loading {
            let current = sink.presentedMultisig(in: multisigs)
            let shown = loading ? "" : current.map(Self.name) ?? store.activeRecord?.displayName ?? ""
            VStack(alignment: .leading, spacing: BrambleSpace.xs) {
                Menu {
                    Button(store.activeRecord?.displayName ?? DappCopy.connectAccount) { choose(nil) }
                    ForEach(multisigs, id: \.id) { record in
                        Button(Self.name(record)) { choose(record.id) }
                    }
                } label: {
                    HStack(spacing: BrambleSpace.sm) {
                        Text(DappCopy.connectAccount)
                            .brambleText(BrambleTypeScale.label, weight: BrambleWeight.semibold)
                            .foregroundStyle(skin.muted)
                        Text(shown)
                            .brambleText(BrambleTypeScale.label)
                            .foregroundStyle(skin.text)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        BrambleIcon(.chevronDown)
                            .foregroundStyle(skin.muted)
                    }
                    .padding(.horizontal, BrambleSpace.md)
                    .frame(minHeight: BrambleControl.hit)
                    .background(skin.elevated, in: FieldShape())
                }
                .accessibilityLabel(DappCopy.connectAccount)
                .accessibilityValue(shown)
                .accessibilityIdentifier("browser-presented-account")
                if unreadable { StatusLine(text: DappCopy.presentedUnreadable, tone: .danger) }
            }
        }
    }

    /// A multisig's name, or the extension's fallback for an unnamed one.
    static func name(_ record: MultisigRecord) -> String {
        record.name ?? DappCopy.multisigAccount
    }

    private func choose(_ multisigId: String?) {
        // A refusal (locked, a multisig removed meanwhile) leaves the choice as the sink re-read it.
        guard (try? sink.present(multisigId, shown: store.network)) != nil, let multisigId else { return }
        // A card needs the multisig's signers: read them now (silent on failure).
        Task { await store.coordination.refreshShared(multisigId) }
    }
}
