import BrambleCore
import SwiftUI

/// A scoped gallery with detail and transfer screens using the same verified identity.
struct NftGalleryScreen: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let account: AccountRecord
    let viewActivity: () -> Void
    @State private var selected: NftGalleryItem?
    @State private var sending = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Section.gap) {
                if let selected {
                    if sending {
                        NftSendScreen(
                            item: selected,
                            account: account,
                            done: { submitted in
                                sending = false
                                if submitted { self.selected = nil }
                            },
                            viewActivity: viewActivity
                        )
                    } else {
                        detail(selected)
                    }
                } else {
                    gallery
                }
            }
            .padding(BrambleMetrics.Screen.shellPadding)
        }
        .id(sending ? "transfer" : selected?.id ?? "gallery")
        .scrollDismissesKeyboard(.interactively)
        .task(id: account.id) { await store.refreshNftGallery(accountId: account.id) }
    }

    private var gallery: some View {
        let state = store.nftGallery.flatMap { $0.accountId == account.id ? $0 : nil }
        return Group {
            FlowHeader(title: "NFTs", network: store.networkLabel) { dismiss() }
            if state?.loading != false {
                ProgressView().accessibilityLabel("Loading NFTs")
            } else {
                StatusLine(text: nftCoverageMessage(state?.view), tone: .muted)
                if let nfts = state?.view?.nfts, !nfts.isEmpty {
                    MenuGroup {
                        ForEach(nfts, id: \.id) { item in
                            MenuRow(icon: .image, title: nftName(item)) { selected = item }
                        }
                    }
                }
                PillButton("Refresh", kind: .secondary, icon: .refresh) {
                    Task { await store.refreshNftGallery(accountId: account.id) }
                }
            }
        }
    }

    private func detail(_ item: NftGalleryItem) -> some View {
        Group {
            FlowHeader(title: nftName(item), network: store.networkLabel) { selected = nil }
            NftImage(item: item, transport: store.portfolio.transport).id(item.id)
            if !item.collection.isEmpty { StatusLine(text: item.collection) }
            Text(item.contract).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
            if !item.name.isEmpty { StatusLine(text: "Token ID \(item.tokenId)") }
            if let details = item.details {
                if !details.description.isEmpty { StatusLine(text: details.description) }
                ForEach(Array(details.attributes.enumerated()), id: \.offset) { _, trait in
                    Text("\(trait.traitType) · \(trait.value)").brambleText(BrambleTypeScale.body)
                }
            }
            PillButton("Send this NFT", icon: .send) { sending = true }
        }
    }
}

func nftName(_ item: NftGalleryItem) -> String {
    item.name.isEmpty ? "Token ID \(item.tokenId)" : item.name
}

/// A short or empty discovery result is authoritative only when the core says it was complete.
func nftCoverageMessage(_ view: NftGalleryView?) -> String? {
    switch view?.coverage {
    case .complete:
        view?.nfts.isEmpty == true ? "No NFTs found for this account." : nil

    case .incomplete:
        "This list may be missing some NFTs."

    case .some(.none):
        "Only NFTs you watch are shown."

    case .some(.unavailable):
        "Couldn't load the NFT list. Only NFTs you watch are shown."

    case nil:
        "Couldn't load the NFT list."
    }
}
