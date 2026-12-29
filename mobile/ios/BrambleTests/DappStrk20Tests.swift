@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// The STRK20 site cards (wallet-core v0.19.0), twin of Android's `DappStrk20CardsTest`,
/// `DappStrk20DecisionsTest` and `UnshownCardTest`: copy, notices, write gating, a disclosure
/// approved end to end against the recorded privacy service, and the host loop over a scripted
/// session (relay bodies inside the gateway only, the write posted once, Deny cancels).
@MainActor
final class DappStrk20Tests: XCTestCase {
    private let origin = "https://app.example.com"
    private let pageId = "0f8fad5b-d9cb-469f-a165-70867728950e"
    private let gateway = "https://wallet.nodes.starknet.org/api/strk20/"
    private static let off = PrivacyCapabilities(
        canRegister: false, canShield: false, canSendPrivately: false, canUnshield: false
    )

    private struct NoNetwork: PortfolioTransport {
        func perform(_: HttpRequest) -> HttpOutcome {
            HttpOutcome(status: 0, retryAfter: nil, body: nil, timedOut: false)
        }
    }

    private func shadow(_ network: NetworkId = .mainnet, label: String = "Market") -> DappCard {
        .strk20ShadowCommitment(
            accountId: "acct", address: "0x1", network: network, label: label, nonce: "0x7", anonymizer: "0xabc"
        )
    }

    // MARK: Copy and notices

    func testBalancesNameOnlyTheApprovedTokens() throws {
        let all = try XCTUnwrap(DappStrk20Cards.copy(
            .strk20Balances(accountId: "a", address: "0x1", network: .mainnet, tokens: []), origin: origin
        ))
        XCTAssertEqual(all.lines, ["Share all private token balances"])
        XCTAssertEqual(all.hint, DappCopy.strk20BalancesHintAll)
        XCTAssertEqual(all.address, "0x1")
        let listed = try XCTUnwrap(DappStrk20Cards.copy(
            .strk20Balances(accountId: "a", address: "0x1", network: .mainnet, tokens: ["0xa", "0xb"]), origin: origin
        ))
        XCTAssertEqual(listed.lines, ["Share private balances for 2 tokens", "Token 0xa", "Token 0xb"])
        XCTAssertEqual(listed.hint, DappCopy.strk20BalancesHintListed)
    }

    func testAShadowCommitmentStatesSiteLabelNonceAndAnonymizer() throws {
        let copy = try XCTUnwrap(DappStrk20Cards.copy(shadow(), origin: origin))
        XCTAssertEqual(copy.lines, [
            "Share a private shadow account commitment for \(origin)",
            "Site-chosen scope label Market",
            "Nonce 0x7",
            "Shadow account anonymizer 0x0000000000000000000000000000000000000000000000000000000000000abc"
        ])
        XCTAssertEqual(copy.action, "Share commitment")
        // A site label is never read as a placeholder.
        let odd = try XCTUnwrap(DappStrk20Cards.copy(shadow(label: "{origin}"), origin: origin))
        XCTAssertEqual(odd.lines[1], "Site-chosen scope label {origin}")
    }

    func testAShadowInvokeSaysSweepCanMoveWhatItLeaves() throws {
        func lines(_ actions: [String], shadow: Strk20ShadowInvokeReview? = nil) throws -> [String] {
            let kind = DappCard.strk20Invoke(
                accountId: "a",
                address: "0x1",
                network: .mainnet,
                actions: actions,
                addressPoisoning: false,
                shadow: shadow
            )
            return try XCTUnwrap(DappStrk20Cards.copy(kind, origin: origin)).lines
        }
        let line = "Shadow account Market, nonce 0x1, collect all. Calls: 0x47.swap([])"
        let facts = Strk20ShadowInvokeReview(
            origin: origin, label: "Market", nonce: 1, anonymizer: "0xabc", settlements: [], collect: .all, calls: []
        )
        XCTAssertEqual(try lines([line], shadow: facts), [
            line,
            "Runs 0 calls through your shadow account #1 for \(origin)",
            "Shadow account anonymizer 0x0000000000000000000000000000000000000000000000000000000000000abc",
            "Nothing settles back into private notes",
            DappCopy.strk20ShadowControl
        ])
        XCTAssertTrue(DappCopy.strk20ShadowControl.contains("Sweep in Settings"))
        XCTAssertEqual(
            try lines([], shadow: facts),
            [DappCopy.strk20Outcome] + DappStrk20Cards.shadowLines(facts),
            "the shadow facts stay when the core lists no action, as on Android"
        )
        XCTAssertEqual(try lines(["Pool call"]), ["Pool call"], "no control line without a shadow invoke")
    }

    /// The extension's `shadowInvokeSummaries` over wallet-core's own notice test batch: an own STRK
    /// note, and ETH plus an untracked token to someone else under `collect_policy: all`.
    func testAShadowInvokeStatesWhatSettlesAndForWhom() {
        let call = MultisigCall(calldata: [], contractAddress: "0x123", entrypoint: "swap")
        let token = { (address: String, symbol: String?) in Strk20SettledToken(address: address, symbol: symbol) }
        let others = [token("0x49d3", "ETH"), token("0x777", nil)]
        let review = Strk20ShadowInvokeReview(
            origin: origin,
            label: "Market",
            nonce: 16,
            anonymizer: "0xabc",
            settlements: [
                Strk20ShadowSettlement(recipient: "0x1", own: true, tokens: [token("0x4718", "STRK")]),
                Strk20ShadowSettlement(recipient: "0x999", own: false, tokens: others)
            ],
            collect: .all,
            calls: [call]
        )
        XCTAssertEqual(DappStrk20Cards.shadowLines(review), [
            "Runs 1 call through your shadow account #16 for \(origin)",
            "Shadow account anonymizer 0x0000000000000000000000000000000000000000000000000000000000000abc",
            "Settles STRK back into private notes",
            "Settles ETH, 0x0000…0777 into a private note for 0x0000…0999",
            "This shadow account's whole ETH, 0x0000…0777 balance goes to 0x0000…0999",
            DappCopy.strk20ShadowControl
        ])
        var diff = review
        diff.collect = .diff
        diff.calls = [call, call]
        let runs = "Runs 2 calls through your shadow account #16 for \(origin)"
        XCTAssertEqual(DappStrk20Cards.shadowLines(diff).first, runs)
        XCTAssertFalse(DappStrk20Cards.shadowLines(diff).contains { $0.hasPrefix("This shadow account's whole") })
    }

    func testTheCoresNoticesUseTheExtensionsLines() {
        XCTAssertEqual(DappStrk20Cards.noticeLine(.noAnonymizer), DappCopy.strk20ServicesUnavailableNotice)
        XCTAssertEqual(DappStrk20Cards.noticeLine(.recordLimit), DappCopy.strk20RecordLimitNotice)
    }

    func testWritesFollowTheCapabilitiesAndReadsAreAlwaysShown() {
        let register = DappCard.strk20Register(accountId: "a", address: "0x1", network: .mainnet)
        XCTAssertTrue(DappRequestSink.isUnshown(register) { Self.off })
        var granted = Self.off
        granted.canRegister = true
        XCTAssertFalse(DappRequestSink.isUnshown(register) { granted })
        XCTAssertFalse(DappRequestSink.isUnshown(shadow()) { Self.off })
    }

    // MARK: Through the real core

    private func connectedSink(service: ScriptedPrivacyService) throws -> DappRequestSink {
        let core = try unlockedCore()
        let account = try mainnetAccountId(core)
        try core.selectAccount(accountId: account)
        let sink = DappRequestSink(core: core, rpc: service, http: NoNetwork(), privacy: service) { Self.off }
        let connect = DappRequest(origin: origin, id: pageId, method: "wallet_requestAccounts", params: nil)
        _ = sink.answer(connect, shown: .mainnet)
        _ = sink.approve(try XCTUnwrap(sink.cards.first), accountId: account)
        return sink
    }

    private var balances: DappRequest {
        DappRequest(origin: origin, id: pageId, method: "wallet_strk20Balances", params: #"{"tokens":[]}"#)
    }

    private func script(_ id: String) throws -> [String: Any] {
        let wire = try privacyFixture("wire", rows: ["cases"])
        let cases = try XCTUnwrap(wire["cases"] as? [[String: Any]])
        return try XCTUnwrap(cases.first { $0["id"] as? String == id }?["script"] as? [String: Any])
    }

    func testAnApprovedDisclosureAnswersThePageWithTheBalances() async throws {
        let service = ScriptedPrivacyService(script: try script("one-token"))
        let sink = try connectedSink(service: service)
        guard case .held = sink.answer(balances, shown: .mainnet) else {
            XCTFail("a disclosure is held as a card")
            return
        }
        let held = try XCTUnwrap(sink.cards.first)
        guard case .strk20Balances = held.kind else {
            XCTFail("expected a balances card, got \(held.kind)")
            return
        }
        var delivered: [DappRequestSink.Settled] = []
        sink.strk20.approve(held) { delivered += $0 }
        await sink.strk20.idle()
        XCTAssertTrue(sink.cards.isEmpty, "the approved card leaves the queue")
        let json = try XCTUnwrap(delivered.first?.json)
        // 1.5 STRK-sized note, as the core answers it: hex base units.
        XCTAssertTrue(json.contains("\"balance\":\"0x14d1120d7b160000\""), json)
        XCTAssertNil(sink.strk20.active)
        // Every body went to the gateway.
        XCTAssertFalse(service.bodies.isEmpty)
        XCTAssertTrue(service.bodies.allSatisfy { $0.0.absoluteString.hasPrefix(gateway) })
    }

    func testAFailedDisclosureShowsTheRequestFailedNotice() async throws {
        let service = ScriptedPrivacyService(script: try script("server-500"))
        let sink = try connectedSink(service: service)
        _ = sink.answer(balances, shown: .mainnet)
        var delivered: [DappRequestSink.Settled] = []
        sink.strk20.approve(try XCTUnwrap(sink.cards.first)) { delivered += $0 }
        await sink.strk20.idle()
        XCTAssertTrue(try XCTUnwrap(delivered.first?.json).contains("\"error\""))
        XCTAssertEqual(sink.strk20.stage, .failed)
        sink.strk20.close()
        XCTAssertNil(sink.strk20.active)
    }

    // MARK: The host loop over a scripted session

    private final class Recorder: PrivacyTransport, RpcTransport, @unchecked Sendable {
        private let lock = NSLock()
        private var urls: [String] = []
        var posts: [String] { lock.withLock { urls } }

        func post(_: Data, to url: URL) -> (status: Int, body: Data) {
            lock.withLock { urls.append(url.absoluteString) }
            return (200, Data("{}".utf8))
        }

        func post(_: String, to _: URL, write _: Bool) throws -> String {
            throw URLError(.notConnectedToInternet)
        }
    }

    private func relay(_ id: UInt64, _ url: String, _ body: Data = Data(#"{"relay":1}"#.utf8)) -> Strk20RelayRequest {
        Strk20RelayRequest(id: id, url: url, body: body, deadlineMs: UInt64.max, maxResponseBytes: 1_000)
    }

    private func flow(
        first: DappStrk20Step,
        recorder: Recorder,
        cancels: @escaping () -> Void = { /* Not counted. */ },
        advance: @escaping (DappStrk20Reply) -> DappStrk20Step
    ) throws -> DappStrk20Flow {
        let network = try mainnet()
        return DappStrk20Flow(
            calls: DappStrk20Flow.Calls(
                approve: { _, _ in first },
                advance: { advance($1) },
                cancel: { _ in
                    cancels()
                    let refused = DappReply.error(code: 113, message: "no", data: nil)
                    return .settled(replies: [DappSettled(requestId: 7, reply: refused)])
                }
            ),
            now: { 0 },
            driverFor: { _ in
                let endpoint = RpcEndpoint(network: network, transport: recorder)
                return Strk20ProofDriver(endpoint: endpoint, network: .mainnet, privacy: recorder)
            },
            unixMs: { 42 }
        )
    }

    private var card: DappRequestSink.Card {
        let kind = DappCard.strk20Invoke(
            accountId: "a",
            address: "0x1",
            network: .mainnet,
            actions: ["Pool call"],
            addressPoisoning: false,
            shadow: nil
        )
        return DappRequestSink.Card(id: "approval", origin: origin, blocked: false, warnings: [], kind: kind)
    }

    func testAPrivateInvokeQuotesReviewsThenRelaysOnce() async throws {
        let recorder = Recorder()
        let fee = Strk20InvokeFee(recipient: "0x3", token: "0x4", amount: "5", expiresAtMs: 0)
        let quoteBody = Data("{\"quote\":\"a body past inline Data storage\"}".utf8)
        var replies: [DappStrk20Reply] = []
        let quote = DappStrk20Step.invokeQuote(request: relay(1, gateway + "paymaster", quoteBody))
        let execute = DappStrk20Step.invokeExecute(request: relay(2, gateway + "paymaster"))
        let flow = try flow(first: quote, recorder: recorder) { reply in
            replies.append(reply)
            switch replies.count {
            case 1:
                return .invokeFeeReview(fee: fee)

            case 2:
                return execute

            default:
                return .settled(replies: [DappSettled(requestId: 7, reply: .result(json: "{}"))])
            }
        }
        var delivered: [DappRequestSink.Settled] = []
        flow.finish = { $0.map { DappRequestSink.Settled(requestId: $0.requestId, json: "\($0.reply)") } }
        flow.approve(card) { delivered += $0 }
        await flow.idle()
        XCTAssertEqual(flow.stage, .invokeFee(fee))
        XCTAssertTrue(quoteBody.allSatisfy { $0 == 0 }, "the quote body is wiped")
        flow.confirm()
        await flow.idle()
        XCTAssertEqual(replies[1], .confirmInvoke(unixMs: 42))
        XCTAssertEqual(recorder.posts, [gateway + "paymaster", gateway + "paymaster"])
        XCTAssertNil(flow.active)
        XCTAssertEqual(delivered.count, 1)
    }

    func testARelayOutsideTheGatewayIsNeverPosted() async throws {
        let recorder = Recorder()
        var replies: [DappStrk20Reply] = []
        let quote = DappStrk20Step.invokeQuote(request: relay(1, "https://evil.example/paymaster"))
        let flow = try flow(first: quote, recorder: recorder) { reply in
            replies.append(reply)
            return .settled(replies: [DappSettled(requestId: 7, reply: .error(code: 163, message: "x", data: nil))])
        }
        flow.approve(card) { _ in /* Not read. */ }
        await flow.idle()
        XCTAssertTrue(recorder.posts.isEmpty)
        guard case .privacy(.transportFailure)? = replies.first else {
            XCTFail("expected a transport failure")
            return
        }
        XCTAssertEqual(flow.stage, .failed)
    }

    func testDenyOnTheReviewCancelsAndAStepOnAnotherNetworkIsRefused() async throws {
        var cancels = 0
        let fee = Strk20InvokeFee(recipient: "0x3", token: "0x4", amount: "5", expiresAtMs: 0)
        let review = try flow(
            first: .invokeFeeReview(fee: fee),
            recorder: Recorder(),
            cancels: { cancels += 1 },
            advance: { _ in .settled(replies: []) }
        )
        review.approve(card) { _ in /* Not read. */ }
        await review.idle()
        review.close()
        XCTAssertEqual(cancels, 1)
        XCTAssertNil(review.active)

        let foreign = try flow(
            first: .prepare(network: .sepolia, step: .wait(delayMs: 0)),
            recorder: Recorder(),
            cancels: { cancels += 1 },
            advance: { _ in
                XCTFail("a foreign step is never answered")
                return .settled(replies: [])
            }
        )
        foreign.approve(card) { _ in /* Not read. */ }
        await foreign.idle()
        XCTAssertEqual(cancels, 2)
    }
}
