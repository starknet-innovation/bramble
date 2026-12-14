@testable import Bramble
import BrambleCore
import XCTest

@MainActor
final class DappTransactionTests: XCTestCase {
    private enum TestFailure: Error { case expectedHeld }

    private static let userRefused = 113
    private static let unknownError = 163
    private static let fundedBalance = "125500000000000000000"
    private let origin = "https://app.example.com"
    private let id = "0f8fad5b-d9cb-469f-a165-70867728950e"

    private struct Connected {
        let sink: DappRequestSink
        let core: WalletCore
        let account: AccountRecord
    }

    private struct ReviewedInvoke {
        let sink: DappRequestSink
        let card: DappRequestSink.Card
        let driver: SendDriver
    }

    private func connected(
        http: PortfolioTransport,
        rpc: RpcTransport = MockNode(),
        tokens: TokenPreferences = TokenPreferences(persisted: nil)
    ) throws -> Connected {
        let core = try unlockedCore()
        let account = try XCTUnwrap(try core.activeAccount())
        let sink = DappRequestSink(core: core, tokens: tokens, rpc: rpc, http: http)
        let connect = DappRequest(origin: origin, id: id, method: "wallet_requestAccounts", params: nil)
        _ = try held(sink.answer(connect, shown: .sepolia))
        _ = sink.approve(try XCTUnwrap(sink.cards.first), accountId: account.id)
        return Connected(sink: sink, core: core, account: account)
    }

    private func held(_ answer: DappRequestSink.Answer) throws -> UInt64 {
        guard case let .held(requestId) = answer else {
            XCTFail("Expected a held request, got \(answer)")
            throw TestFailure.expectedHeld
        }
        return requestId
    }

    private func object(_ json: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    }

    private struct TokenMetadataNode: PortfolioTransport {
        var chainId = "0x534e5f5345504f4c4941"
        private static let metadata = ["0x5a656420546f6b656e", "0x5a5a54", "0x12"]
        private static let httpOK: UInt16 = 200

        func perform(_ request: HttpRequest) -> HttpOutcome {
            let body = Data((request.body ?? "").utf8)
            let call = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
            let rpcId = call?["id"] as? Int ?? 0
            let result = Self.metadata.indices.contains(rpcId - 1)
                ? #"["\#(Self.metadata[rpcId - 1])"]"#
                : #""\#(chainId)""#
            let reply = #"{"jsonrpc":"2.0","id":\#(rpcId),"result":\#(result)}"#
            return HttpOutcome(status: Self.httpOK, retryAfter: nil, body: Data(reply.utf8), timedOut: false)
        }
    }

    private func watchRequest() -> DappRequest {
        let params = #"{"type":"ERC20","options":{"address":"0x5678","symbol":"FAKE"}}"#
        return DappRequest(origin: origin, id: id, method: "wallet_watchAsset", params: params)
    }

    func testWatchAssetUsesChainMetadataAndPersistsOnlyTheNewToken() async throws {
        let tokens = TokenPreferences(persisted: nil)
        let sink = try connected(http: TokenMetadataNode(), tokens: tokens).sink
        let requestId = try held(sink.answer(watchRequest(), shown: .sepolia))
        let earlyReplies = await sink.readReply(requestId)
        XCTAssertTrue(earlyReplies.isEmpty)
        let card = try XCTUnwrap(sink.cards.first)
        guard case let .watchAsset(token, alreadyTracked) = card.kind else {
            XCTFail("Expected a watch request")
            return
        }
        XCTAssertFalse(alreadyTracked)
        XCTAssertEqual(token.symbol, "ZZT")
        XCTAssertFalse(tokens.tracked(network: .sepolia).contains { $0.token.id == token.id })
        var persisted: String?
        let approved = sink.watchAsset(card) { persisted = tokens.persisted() }
        XCTAssertEqual(approved.map(\.requestId), [requestId])
        XCTAssertTrue(try XCTUnwrap(persisted).contains("dappTokenIds"))

        let nextId = try held(sink.answer(watchRequest(), shown: .sepolia))
        _ = await sink.readReply(nextId)
        let notice = try XCTUnwrap(sink.cards.first)
        XCTAssertEqual(notice.kind, .watchAsset(token: token, alreadyTracked: true))
        let dismissed = sink.deny(notice)
        let json = try object(try XCTUnwrap(dismissed.first).json)
        XCTAssertEqual(json["result"] as? Bool, true)
        XCTAssertEqual(tokens.persisted(), persisted)
    }

    func testWatchAssetReadFromTheWrongChainAndReadAfterNavigationCannotCreateCards() async throws {
        let sink = try connected(http: TokenMetadataNode(chainId: "0x534e5f4d41494e")).sink
        let mismatched = try held(sink.answer(watchRequest(), shown: .sepolia))
        let refused = await sink.readReply(mismatched)
        XCTAssertEqual(refused.map(\.requestId), [mismatched])
        XCTAssertTrue(sink.cards.isEmpty)
        let abandoned = try held(sink.answer(watchRequest(), shown: .sepolia))
        sink.pageGone()
        let late = await sink.readReply(abandoned)
        XCTAssertTrue(late.isEmpty)
        XCTAssertTrue(sink.cards.isEmpty)
    }

    private func invokeCard(_ sink: DappRequestSink) throws -> (UInt64, DappRequestSink.Card) {
        let network = try sepolia()
        let token = try XCTUnwrap(network.tokens.first { $0.symbol == "STRK" })
        let calls = #"{"calls":[{"contractAddress":"\#(token.address)","entrypoint":"transfer","# +
            #""calldata":["0x123","0x1","0x0"]}]}"#
        let request = DappRequest(origin: origin, id: id, method: "wallet_addInvokeTransaction", params: calls)
        let requestId = try held(sink.answer(request, shown: .sepolia))
        return (requestId, try XCTUnwrap(sink.cards.first))
    }

    func testInvokeStartsOnePlanAndCancellingBeforeConfirmationRefusesThePage() throws {
        let sink = try connected(http: TokenMetadataNode()).sink
        let (requestId, card) = try invokeCard(sink)
        guard case let .plan(plan) = sink.invoke(card, feeBalance: nil) else {
            XCTFail("Expected a transfer plan")
            return
        }
        XCTAssertTrue(sink.settleInvoke(card).isEmpty)
        guard case let .settled(duplicate) = sink.invoke(card, feeBalance: nil) else {
            XCTFail("Approval started a second transfer plan")
            return
        }
        XCTAssertTrue(duplicate.isEmpty)
        plan.cancel()
        let replies = sink.settleInvoke(card)
        XCTAssertEqual(replies.map(\.requestId), [requestId])
        let json = try object(try XCTUnwrap(replies.first).json)
        XCTAssertEqual((json["error"] as? [String: Any])?["code"] as? Int, Self.userRefused)
        XCTAssertTrue(sink.settleInvoke(card).isEmpty)
    }

    func testAPageLeavingKeepsTheInvokeSheetOnlyWhileSubmitting() throws {
        let sink = try connected(http: TokenMetadataNode()).sink
        let (_, card) = try invokeCard(sink)
        guard case let .plan(plan) = sink.invoke(card, feeBalance: nil) else {
            XCTFail("Expected a transfer plan")
            return
        }
        sink.submitting = true
        sink.pageGone()
        XCTAssertEqual(sink.invoking?.id, card.id)
        sink.submitting = false
        sink.pageGone()
        XCTAssertNil(sink.invoking)
        plan.cancel()
    }

    private func reviewInvoke(node: MockNode) async throws -> ReviewedInvoke {
        let connection = try connected(http: TokenMetadataNode(), rpc: node)
        let sink = connection.sink, core = connection.core, account = connection.account
        node.pendingHash = { (try? core.activity(accountId: account.id))?.first?.hash }
        let (_, card) = try invokeCard(sink)
        guard case let .plan(plan) = sink.invoke(card, feeBalance: Self.fundedBalance) else {
            XCTFail("Expected a transfer plan")
            throw TestFailure.expectedHeld
        }
        let driver = SendDriver(plan: plan, network: try sepolia(), transport: node, account: account)
        let reviewed = try await driver.run(from: .start)
        XCTAssertEqual(reviewed, .review)
        XCTAssertEqual(plan.currentReview()?.canConfirm, true)
        XCTAssertFalse(node.posts.contains(where: \.write))
        XCTAssertTrue(sink.settleInvoke(card).isEmpty)
        return ReviewedInvoke(sink: sink, card: card, driver: driver)
    }

    func testConfirmedInvokeReturnsAcceptedHashOnce() async throws {
        let node = MockNode()
        let review = try await reviewInvoke(node: node)
        let submitted = try await review.driver.run(from: .confirm)
        guard case .broadcast = submitted else {
            XCTFail("Expected node acceptance, got \(submitted)")
            return
        }
        let replies = review.sink.settleInvoke(review.card)
        let json = try object(try XCTUnwrap(replies.first).json)
        let result = try XCTUnwrap(json["result"] as? [String: Any])
        let hash = try XCTUnwrap(result["transaction_hash"] as? String)
        let recorded = try XCTUnwrap(node.pendingHash())
        let returnedDigits = hash.dropFirst(2).drop { $0 == "0" }
        let recordedDigits = recorded.dropFirst(2).drop { $0 == "0" }
        XCTAssertEqual(returnedDigits, recordedDigits)
        XCTAssertTrue(review.sink.settleInvoke(review.card).isEmpty)
        XCTAssertEqual(node.posts.filter(\.write).count, 1)
    }

    func testLostInvokeReplyIsUnknownAndWritesOnlyOnce() async throws {
        let node = MockNode()
        node.failWrites = true
        let review = try await reviewInvoke(node: node)
        let submitted = try await review.driver.run(from: .confirm)
        guard case let .failed(failure) = submitted else {
            XCTFail("Expected unknown status, got \(submitted)")
            return
        }
        XCTAssertEqual(failure.code, .submissionIndeterminate)
        let replies = review.sink.settleInvoke(review.card)
        let json = try object(try XCTUnwrap(replies.first).json)
        XCTAssertEqual((json["error"] as? [String: Any])?["code"] as? Int, Self.unknownError)
        XCTAssertTrue(review.sink.settleInvoke(review.card).isEmpty)
        XCTAssertEqual(node.posts.filter(\.write).count, 1)
    }

    /// The node refuses the fee estimate taken at confirm (audit A12): nothing was signed, and the
    /// page gets UNKNOWN_ERROR (163), as the extension answers, not the person's refusal (113).
    func testAnEstimateRefusedAtConfirmAnswersUnknownError() async throws {
        let node = MockNode()
        let review = try await reviewInvoke(node: node)
        node.failEstimate = true
        let submitted = try await review.driver.run(from: .confirm)
        guard case let .failed(failure) = submitted else {
            XCTFail("Expected the node's refusal, got \(submitted)")
            return
        }
        XCTAssertEqual(failure.code, .nodeError)
        let replies = review.sink.settleInvoke(review.card)
        let json = try object(try XCTUnwrap(replies.first).json)
        XCTAssertEqual((json["error"] as? [String: Any])?["code"] as? Int, Self.unknownError)
        XCTAssertFalse(node.posts.contains(where: \.write))
    }
}
