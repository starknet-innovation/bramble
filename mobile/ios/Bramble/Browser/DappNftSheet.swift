import BrambleCore
import SwiftUI

/// A site can ask the wallet to show an NFT. The collection standard here is the site's claim.
struct DappNftSheet: View {
    @Environment(WalletStore.self) private var store
    let card: DappRequestSink.Card
    let contract: String
    let network: NetworkId
    let tokenId: String
    let standard: NftStandard
    let decline: () -> Void
    let leave: () -> Void
    let approve: (String) -> Void
    @State private var armed = false

    var body: some View {
        let account = store.activeRecord.flatMap { $0.network == network ? $0 : nil }
        DappApprovalSheet(card: card, title: DappCopy.watchNftTitle) {
            StatusLine(text: networkName(network))
            Text(contract).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
            StatusLine(text: "\(DappCopy.watchNftTokenId) \(tokenId)")
            StatusLine(text: standard == .erc721 ? DappCopy.watchNftClaim721 : DappCopy.watchNftClaim1155)
            if store.nftsVisible {
                if let account { SendOriginCard(account: account) }
                HStack(spacing: BrambleSpace.sm) {
                    PillButton(DappCopy.signDeny, kind: .secondary, action: decline)
                    PillButton(DappCopy.watchNftAction, icon: .check) {
                        if let account { approve(account.id) }
                    }
                    .disabled(!armed || card.blocked || store.busy || account == nil)
                }
                PillButton(DappCopy.leaveSite, kind: .ghost, action: leave)
            } else {
                PillButton(DappCopy.closeRequest, kind: .secondary, action: decline)
            }
        }
        .task(id: card.id) { armed = await armDappApproval() }
    }
}
