import BrambleCore
import SwiftUI

/// The connection card (the extension's `approval-connect-card.ts`): the site, its warnings, the
/// account it would see, and Cancel before Connect. The core shares the active account, so
/// choosing another account switches to it first. A blocked site can only be cancelled. Leave site
/// cancels and closes the browser, so a site that keeps asking cannot hold the person on its card.
/// With a multisig presented, the card shows it and Connect shares it; while the saved choice
/// cannot be opened, Connect waits until the person picks an account.
struct ConnectSheet: View {
    // ponytail: the extension has no tap delay; 500 ms against a page timing a tap onto Connect.
    private static let armDelayMs = 500

    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @State private var armed = false
    let card: DappRequestSink.Card
    let sink: DappRequestSink
    /// The account approved (echoed as `reviewed_account_id`), or nil for Cancel.
    let decide: (String?) -> Void
    let leave: () -> Void

    var body: some View {
        // Only this network's: just after a switch the list can still hold the last network's.
        let multisigs = store.coordination.multisigs.filter { $0.network == store.network }
        let multisig = sink.presentedMultisig(in: multisigs)
        let loading = sink.presentedMultisigLoading(in: multisigs, network: store.network)
        let shared = sink.presented == .unreadable || loading ? nil : multisig?.id ?? store.activeRecord?.id
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Section.gap) {
                Eyebrow(text: DappCopy.connectTitle)
                Text(card.origin)
                    .brambleText(BrambleTypeScale.mono, weight: BrambleWeight.semibold, mono: true)
                    .accessibilityAddTraits(.isHeader)
                ForEach(card.warnings, id: \.self) { warning in
                    StatusLine(text: warning, tone: card.blocked ? .danger : .muted)
                }
                PresentedAccountPicker(sink: sink)
                if loading {
                    ProgressView()
                } else if let multisig {
                    Text(multisig.address).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
                } else {
                    Text(DappCopy.connectAccount)
                        .brambleText(BrambleTypeScale.label, weight: BrambleWeight.semibold)
                        .foregroundStyle(skin.muted)
                    if store.visibleRecords.isEmpty {
                        StatusLine(text: DappCopy.connectSelectAccount)
                    }
                    ForEach(store.visibleRecords, id: \.id) { record in accountRow(record) }
                }
                StatusLine(text: DappCopy.connectShares)
                StatusLine(text: DappCopy.connectNoFee)
                HStack(spacing: BrambleSpace.sm) {
                    PillButton(DappCopy.connectCancel, kind: .secondary) { decide(nil) }
                    PillButton(DappCopy.connectAction, icon: .check) { decide(shared) }
                        .disabled(!armed || card.blocked || shared == nil || store.busy)
                }
                PillButton(DappCopy.leaveSite, kind: .ghost, action: leave)
            }
            .padding(BrambleMetrics.Screen.shellPadding)
        }
        .background(skin.bg.ignoresSafeArea())
        .task(id: card.id) {
            armed = false
            try? await Task.sleep(for: .milliseconds(Self.armDelayMs))
            armed = true
        }
    }

    private func accountRow(_ record: AccountRecord) -> some View {
        let selected = record.id == store.activeRecord?.id
        return Button {
            if !selected { Task { await store.select(id: record.id) } }
        } label: {
            HStack(spacing: BrambleSpace.sm) {
                AccountAvatarView(address: record.address)
                VStack(alignment: .leading) {
                    Text(record.displayName)
                        .brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                        .lineLimit(1)
                    Text(record.shortAddress)
                        .brambleText(BrambleTypeScale.mono, mono: true)
                        .foregroundStyle(skin.muted)
                }
                Spacer(minLength: 0)
                if selected { BrambleIcon(.check).foregroundStyle(skin.accent) }
            }
            .padding(BrambleSpace.sm)
        }
        .buttonStyle(
            FillPressStyle(
                fill: selected ? skin.accentSoft : .clear,
                pressed: skin.softPress,
                shape: FieldShape(),
                scale: BramblePress.drawerRow
            )
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(record.displayName), \(record.shortAddress)")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}
