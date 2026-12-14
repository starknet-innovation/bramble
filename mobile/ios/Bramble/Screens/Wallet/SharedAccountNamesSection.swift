import BrambleCore
import SwiftUI

/// "Shared accounts" in Manage (`multisigNameRow` in `account-names.ts`, audit A7): one name field
/// per shared account on this network, each saved through `wallet.renameMultisig`. An empty name
/// clears it, and the account falls back to "Multisig account". Renders nothing without one.
struct SharedAccountNamesSection: View {
    @Environment(WalletStore.self) private var store

    var body: some View {
        Group {
            if !store.coordination.multisigs.isEmpty {
                VStack(alignment: .leading, spacing: BrambleMetrics.Section.gap) {
                    Eyebrow(text: "Shared accounts")
                    ForEach(store.coordination.multisigs, id: \.id) { SharedAccountNameRow(record: $0) }
                }
            }
        }
        .task { await store.coordination.refresh() }
    }
}

/// One shared account's name form; the id comes from the row, never from the selection.
private struct SharedAccountNameRow: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    let record: MultisigRecord
    @State private var name = ""
    @State private var failure: String?
    @State private var saving = false

    /// The drawer's and header's name for an unnamed shared account.
    private static let unnamed = "Multisig account"

    var body: some View {
        // The short address keeps two unnamed accounts apart for a screen reader.
        let accessible = "\(Self.unnamed) \(shortAddress(record.address))"
        VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            HStack(spacing: BrambleMetrics.Drawer.rowGap) {
                AccountAvatarView(address: record.address)
                BrambleField(placeholder: Self.unnamed, text: $name)
                    .accessibilityLabel("Name for \(accessible)")
                    .onChange(of: name) { _, value in
                        let limit = Int(multisigLimits().nameLength)
                        if value.utf16.count > limit { name = String(value.prefix(limit)) }
                    }
            }
            HStack(spacing: BrambleSpace.sm) {
                Text(shortAddress(record.address))
                    .brambleText(BrambleTypeScale.mono, weight: BrambleWeight.semibold, mono: true)
                    .foregroundStyle(skin.muted)
                CopyButton(value: record.address, label: "Copy \(accessible) address")
                Text("Multisig").brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
                Spacer(minLength: 0)
                PillButton("Save", kind: .secondary, icon: .check, busy: saving, small: true) { save() }
                    .accessibilityLabel("Save name for \(accessible)")
            }
            StatusLine(text: failure, tone: .danger)
        }
        .onAppear { name = record.name ?? "" }
    }

    private func save() {
        saving = true
        Task {
            do {
                store.notify(try await store.coordination.renameShared(record.id, name: name))
                failure = nil
            } catch {
                store.toast = "Name update failed"
                failure = describeRefusal(error)
            }
            saving = false
        }
    }
}
