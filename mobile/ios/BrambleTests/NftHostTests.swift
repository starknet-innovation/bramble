@testable import Bramble
import BrambleCore
import XCTest

@MainActor
final class NftHostTests: XCTestCase {
    private let request = DappRequest(
        origin: "https://app.example.com",
        id: "0f8fad5b-d9cb-469f-a165-70867728950e",
        method: "wallet_watchAsset",
        params: #"{"type":"ERC721","options":{"address":"0x99","tokenId":"42"}}"#
    )

    func testGalleryKeepsProvedItemsAndReportsIncompleteCoverage() async throws {
        let core = try unlockedCore()
        let account = try XCTUnwrap(try core.activeAccount())
        try core.setNftIndexerUrl(url: "https://indexer.example/api")
        let tokens = TokenPreferences(persisted: nil)
        let node = NftNode(owner: account.address)
        let run = try core.nftGallery(accountId: account.id, tokens: tokens, includeWatched: true)
        let endpoints = PortfolioEndpoints(transport: node)
        let network = endpointNetwork(account.network, wallet: core)
        let gallery = try await endpoints.gallery(run, on: network)
        XCTAssertEqual(gallery.coverage, .incomplete)
        XCTAssertEqual(gallery.nfts.map(\.tokenId), ["42"])
        XCTAssertEqual(nftCoverageMessage(gallery), "This list may be missing some NFTs.")

        let transfer = try core.prepareNftTransfer(
            accountId: account.id, contract: "0x98", tokenId: "43", recipient: "0x123", tokens: tokens
        )
        let answered = await endpoints.drive(transfer, on: network)
        XCTAssertFalse(answered)
        XCTAssertThrowsError(try transfer.plan(feeBalance: nil))
    }

    func testWatchRefreshesAfterSaveAndFailedRecheckDoesNotSave() async throws {
        let core = try unlockedCore()
        let account = try XCTUnwrap(try core.activeAccount())
        for held in [false, true] {
            let node = NftNode(owner: held ? account.address : "0x123")
            let sink = DappRequestSink(core: core, http: node)
            let card = try nftCard(sink, account: account)
            var refreshes = 0
            var savedToken: String?
            let replies = await sink.watchNft(card, accountId: account.id) {
                refreshes += 1
                savedToken = try? core.watchedNfts().first?.tokenId
            }
            let reply = try object(XCTUnwrap(replies.first).json)
            XCTAssertEqual(refreshes, held ? 1 : 0)
            XCTAssertEqual(savedToken, held ? "42" : nil)
            if held {
                XCTAssertEqual(reply["result"] as? Bool, true)
            } else {
                XCTAssertEqual((reply["error"] as? [String: Any])?["code"] as? Int, 163)
                XCTAssertTrue(try core.watchedNfts().isEmpty)
            }
        }
    }

    func testWithdrawalDuringOwnershipReadDiscardsPositiveReply() async throws {
        let core = try unlockedCore()
        let account = try XCTUnwrap(try core.activeAccount())
        let node = NftNode(owner: account.address)
        let sink = DappRequestSink(core: core, http: node)
        let card = try nftCard(sink, account: account)
        await node.beforeCall {
            XCTAssertTrue(sink.cards.isEmpty)
            sink.pageGone()
        }
        let replies = await sink.watchNft(card, accountId: account.id) { XCTFail("Withdrawn watch refreshed") }
        XCTAssertTrue(replies.isEmpty)
        XCTAssertTrue(try core.watchedNfts().isEmpty)
    }

    func testExpiryDuringOwnershipReadRefusesPageAndDropsReply() async throws {
        let clock = NftApprovalClock()
        let core = try unlockedCore(clock: clock)
        let account = try XCTUnwrap(try core.activeAccount())
        let node = NftNode(owner: account.address)
        let sink = DappRequestSink(core: core, http: node)
        let card = try nftCard(sink, account: account)
        await node.beforeCall { clock.expireApproval() }

        let replies = await sink.watchNft(card, accountId: account.id) { XCTFail("Expired watch refreshed") }
        let reply = try object(XCTUnwrap(replies.first).json)
        XCTAssertEqual(replies.count, 1)
        XCTAssertEqual((reply["error"] as? [String: Any])?["code"] as? Int, 113)
        XCTAssertTrue(sink.settleExpired().isEmpty)
        XCTAssertTrue(try core.watchedNfts().isEmpty)
    }

    func testDisplayOffStillQueuesACardAndCloseDeniesIt() throws {
        let core = try unlockedCore()
        try core.setNftsShown(shown: false)
        let account = try XCTUnwrap(try core.activeAccount())
        let sink = DappRequestSink(core: core, http: NftNode(owner: account.address))
        let card = try nftCard(sink, account: account)
        let reply = try object(XCTUnwrap(sink.deny(card).first).json)
        XCTAssertEqual((reply["error"] as? [String: Any])?["code"] as? Int, 113)
        XCTAssertTrue(try core.watchedNfts().isEmpty)
    }

    private func nftCard(_ sink: DappRequestSink, account: AccountRecord) throws -> DappRequestSink.Card {
        guard case .held = sink.answer(request, shown: account.network) else {
            throw TestFailure.expectedCard
        }
        let card = try XCTUnwrap(sink.cards.first)
        guard case let .watchNft(_, network, tokenId, _) = card.kind else { throw TestFailure.expectedCard }
        XCTAssertEqual(network, account.network)
        XCTAssertEqual(tokenId, "42")
        return card
    }

    private func object(_ text: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    }

    private enum TestFailure: Error { case expectedCard }
}

private actor NftNode: PortfolioTransport {
    let owner: String
    private static let httpOK: UInt16 = 200
    private var onCall: (@MainActor @Sendable () -> Void)?

    init(owner: String) { self.owner = owner }

    func beforeCall(_ action: @escaping @MainActor @Sendable () -> Void) { onCall = action }

    func perform(_ request: HttpRequest) async -> HttpOutcome {
        if request.url.hasPrefix("https://indexer.example/") {
            return answer(#"[{"contract_address":"0x98","token_id":"43"},{"contract_address":"0x99","token_id":"42"}]"#)
        }
        let call = (try? JSONSerialization.jsonObject(with: Data((request.body ?? "").utf8))) as? [String: Any]
        let id = call?["id"] as? UInt64 ?? 0
        if call?["method"] as? String == "starknet_chainId" {
            return answer(#"{"jsonrpc":"2.0","id":\#(id),"result":"0x534e5f5345504f4c4941"}"#)
        }
        await onCall?()
        let params = call?["params"] as? [String: Any]
        let payload = params?["request"] as? [String: Any]
        if (payload?["contract_address"] as? String)?.hasSuffix("98") == true {
            return HttpOutcome(status: 0, retryAfter: nil, body: nil, timedOut: false)
        }
        return answer(#"{"jsonrpc":"2.0","id":\#(id),"result":["\#(owner)"]}"#)
    }

    private func answer(_ json: String) -> HttpOutcome {
        HttpOutcome(status: Self.httpOK, retryAfter: nil, body: Data(json.utf8), timedOut: false)
    }
}

/// Advances beyond the five-minute approval window while the wallet is still unlocked.
private final class NftApprovalClock: HostClock, @unchecked Sendable {
    private let lock = NSLock()
    private var milliseconds: UInt64 = 1
    private static let afterExpiry: UInt64 = 300_002

    func monotonicMs() -> UInt64 { lock.withLock { milliseconds } }
    func bootId() -> String { "nft-approval-test" }

    func expireApproval() {
        lock.withLock { milliseconds = Self.afterExpiry }
    }
}
