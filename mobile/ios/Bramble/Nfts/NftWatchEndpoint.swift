import BrambleCore
import Foundation

/// This cursor moves only when core restarts the ownership proof. Chain verification stays
/// tied to that endpoint, including across a multi-step proof.
struct NftWatchEndpoint {
    let urls: [String]
    private var index = 0
    private var verified = false

    init(urls: [String]) { self.urls = urls }

    var hasNext: Bool { index + 1 < urls.count }

    mutating func advance() {
        index += 1
        verified = false
    }

    mutating func send(_ call: RpcRequest, network: NetworkId, via endpoints: PortfolioEndpoints) async -> RpcReply {
        let unanswered = RpcReply(id: call.id, status: 0, body: nil)
        guard urls.indices.contains(index), let url = URL(string: urls[index]) else { return unanswered }
        if !verified { verified = await endpoints.verify(url, network: network) }
        guard verified else { return unanswered }
        return await endpoints.send(call, to: url)
    }
}

extension NftTransfer: AllowanceReads {}

extension PortfolioEndpoints {
    /// Drive core-owned discovery, ownership and metadata. Feed back every response in a batch
    /// so a failed proof cannot hide successful proofs from the same endpoint.
    func gallery(_ run: NftGallery, on network: NetworkInfo) async throws -> NftGalleryView {
        await fetchNftDocuments(run)
        var calls = run.nextCalls()
        for url in network.rpcUrls.compactMap(URL.init(string:)) {
            guard !calls.isEmpty, !Task.isCancelled else { break }
            guard await verify(url, network: network.network) else { continue }
            calls = await driveGallery(run, calls: calls, to: url)
        }
        await fetchNftDocuments(run)
        return try run.finish()
    }

    private func driveGallery(_ run: NftGallery, calls: [RpcRequest], to url: URL) async -> [RpcRequest] {
        var pending = calls
        while !pending.isEmpty, !Task.isCancelled {
            let steps = await send(pending, to: url).map { run.accept(reply: $0) }
            await fetchNftDocuments(run)
            if steps.contains(.transport) {
                run.restart()
                return run.nextCalls()
            }
            pending = run.nextCalls()
        }
        return []
    }

    private func fetchNftDocuments(_ run: NftGallery) async {
        for call in run.httpRequests() {
            guard !Task.isCancelled else { return }
            run.acceptHttp(key: call.key, outcome: await transport.perform(call.request))
        }
    }
}

extension WalletStore {
    /// App Store 3.1.1 review is required before enabling NFT screens in release builds.
    var nftsVisible: Bool {
        #if DEBUG
        (try? core.nftsShown()) == true
        #else
        false
        #endif
    }

    func loadNftGallery(for account: AccountRecord) async throws -> NftGalleryView {
        let run = try core.nftGallery(accountId: account.id, tokens: portfolio.preferences, includeWatched: true)
        return try await portfolio.endpoints.gallery(run, on: endpointNetwork(account.network, wallet: core))
    }
}

/// A gallery snapshot is scoped to the exact account and discarded on lock.
struct AccountNftGallery {
    let accountId: String
    var ticket = UUID()
    var loading = true
    var view: NftGalleryView?
}

extension WalletStore {
    /// A save or a manual refresh replaces the snapshot. Discard overtaken reads.
    func refreshNftGallery(accountId: String) async {
        guard nftsVisible, let account = activeRecord, account.id == accountId else { return }
        let state = AccountNftGallery(accountId: accountId)
        nftGallery = state
        let view = try? await loadNftGallery(for: account)
        guard !Task.isCancelled, nftGallery?.ticket == state.ticket,
              activeRecord?.id == accountId, nftsVisible else { return }
        nftGallery = AccountNftGallery(accountId: accountId, loading: false, view: view)
    }
}
