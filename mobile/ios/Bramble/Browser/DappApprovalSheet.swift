import BrambleCore
import SwiftUI

/// The network and token cards use core's reviewed network and token metadata.
struct DappAssetOrNetworkSheet: View {
    @Environment(WalletStore.self) private var store
    let card: DappRequestSink.Card
    let decline: () -> Void
    let leave: () -> Void
    let approve: () -> Void
    @State private var armed = false

    var body: some View {
        DappApprovalSheet(card: card, title: title) {
            switch card.kind {
            case let .switchChain(network):
                StatusLine(text: networkName(network))
                actions(DappCopy.switchAction, enabled: store.activeRecord != nil)

            case let .watchAsset(token, alreadyTracked):
                StatusLine(text: "\(token.name) (\(token.symbol))")
                StatusLine(text: networkName(token.network))
                Text(token.address).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
                if alreadyTracked {
                    StatusLine(text: DappCopy.watchAlreadyTracked)
                    PillButton(DappCopy.closeRequest, kind: .secondary, action: decline)
                } else {
                    actions(DappCopy.watchAction, enabled: true)
                }

            default:
                EmptyView()
            }
            PillButton(DappCopy.leaveSite, kind: .ghost, action: leave)
        }
        .task(id: card.id) { armed = await armDappApproval() }
    }

    private var title: String {
        if case .switchChain = card.kind { return DappCopy.switchTitle }
        return DappCopy.watchTitle
    }

    private func actions(_ label: String, enabled: Bool) -> some View {
        HStack(spacing: BrambleSpace.sm) {
            PillButton(DappCopy.signDeny, kind: .secondary, action: decline)
            PillButton(label, icon: .check, action: approve)
                .disabled(!armed || card.blocked || store.busy || !enabled)
        }
    }
}

/// Shared scrollable shell for the new core approval cards.
struct DappApprovalSheet<Content: View>: View {
    @Environment(\.skin) private var skin
    let card: DappRequestSink.Card
    let title: String?
    @ViewBuilder let content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Section.gap) {
                if let title { Eyebrow(text: title) }
                Text(card.origin)
                    .brambleText(BrambleTypeScale.mono, weight: BrambleWeight.semibold, mono: true)
                    .accessibilityAddTraits(.isHeader)
                ForEach(card.warnings, id: \.self) { warning in
                    StatusLine(text: warning, tone: card.blocked ? .danger : .muted)
                }
                content()
            }
            .padding(BrambleMetrics.Screen.shellPadding)
        }
        .background(skin.bg.ignoresSafeArea())
    }
}

func networkName(_ network: NetworkId) -> String {
    supportedNetworks().first { $0.network == network }?.name ?? ""
}

/// Matches the existing connect and sign sheets' delay before a positive action.
func armDappApproval() async -> Bool {
    try? await Task.sleep(for: .milliseconds(approvalArmMs))
    return !Task.isCancelled
}

private let approvalArmMs = 500
