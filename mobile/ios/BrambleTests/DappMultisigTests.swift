@testable import Bramble
import BrambleCore
import XCTest

/// A presented multisig in the browser (wallet-core `docs/dapp-host.md`): choosing it tells the
/// page, its invoke card is shown, threshold 1 runs the ordinary plan and above 1 approving stores
/// the calls for the other signers without sending, and a selection file that cannot be opened
/// shows sites no account until the person clears it. Over the fixture multisig's fake node; no
/// test reaches the network and none writes to the node.
@MainActor
final class DappMultisigTests: XCTestCase {
    private enum TestFailure: Error { case expectedHeld }

    private static let userRefused = 113
    private static let unknownError = 163
    private let origin = "https://app.example.com"
    private let id = "0f8fad5b-d9cb-469f-a165-70867728950e"
    private var sent: [[String]] = []

    private struct NoNetwork: PortfolioTransport {
        func perform(_: HttpRequest) -> HttpOutcome {
            HttpOutcome(status: 0, retryAfter: nil, body: nil, timedOut: false)
        }
    }

    private struct Presented {
        let wallet: MultisigWallet
        let sink: DappRequestSink
        let multisigId: String
    }

    /// The fixture wallet with a Sepolia signer active, a page at `origin` listening, and the
    /// multisig `threshold` (the fixture's 2, or a counterfactual 1 over the same signers) read from
    /// the node, as the shared account's refresh does (a card needs its signers), and presented.
    private func presented(threshold: UInt32 = 2) async throws -> Presented {
        let wallet = try MultisigWallet.make(bundle: Bundle(for: Self.self))
        try wallet.core.selectAccount(accountId: try wallet.signer(0))
        var (multisigId, address) = (wallet.multisigId, wallet.address)
        if threshold == 1 {
            let keys = try (0...2).map { try wallet.signerKey($0) }
            let record = try wallet.core.saveMultisigSetup(
                network: .sepolia,
                name: nil,
                config: ArgentMultisigConfig(threshold: 1, signerPublicKeys: keys),
                salt: "0x1",
                deployerAccountId: try wallet.signer(0)
            )
            (multisigId, address) = (record.id, record.address)
        }
        wallet.node.threshold = Int(threshold)
        let read = try await ChainReads.authority(of: address, on: wallet.network, via: wallet.node)
        _ = try wallet.core.refreshMultisig(read: read, signers: nil, stale: nil)
        let sink = DappRequestSink(core: wallet.core, rpc: wallet.node, http: NoNetwork())
        sink.page.committed(origin)
        sink.page.emit = { [weak self] _, accounts in self?.sent.append(accounts) }
        try sink.present(multisigId, shown: .sepolia)
        return Presented(wallet: wallet, sink: sink, multisigId: multisigId)
    }

    private func held(_ answer: DappRequestSink.Answer) throws -> UInt64 {
        guard case let .held(requestId) = answer else {
            XCTFail("Expected a held request, got \(answer)")
            throw TestFailure.expectedHeld
        }
        return requestId
    }

    private func error(_ settled: [DappRequestSink.Settled]) throws -> [String: Any] {
        let json = try XCTUnwrap(settled.first).json
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        return try XCTUnwrap(object["error"] as? [String: Any])
    }

    /// Connects the presented multisig through its card, echoing its id as the reviewed account.
    private func connect(_ presented: Presented) throws {
        let request = DappRequest(origin: origin, id: id, method: "wallet_requestAccounts", params: nil)
        _ = try held(presented.sink.answer(request, shown: .sepolia))
        let card = try XCTUnwrap(presented.sink.cards.first)
        XCTAssertEqual(presented.sink.approve(card, accountId: presented.multisigId).count, 1)
    }

    /// The fixture proposal's STRK transfer, as a site sends it.
    private func invokeCard(_ presented: Presented) throws -> DappRequestSink.Card {
        let calls: [[String: Any]] = try fixtureValue(presented.wallet.proposal, "calls")
        let params = String(decoding: try JSONSerialization.data(withJSONObject: ["calls": calls]), as: UTF8.self)
        let request = DappRequest(origin: origin, id: id, method: "wallet_addInvokeTransaction", params: params)
        _ = try held(presented.sink.answer(request, shown: .sepolia))
        return try XCTUnwrap(presented.sink.cards.first, "a multisig's invoke card is shown, not declined")
    }

    func testPresentingTellsThePage() async throws {
        let presented = try await presented()
        let sink = presented.sink
        XCTAssertEqual(sink.presented, .multisig(presented.multisigId))
        XCTAssertEqual(try presented.wallet.core.selectedMultisig(), presented.multisigId)
        try connect(presented)
        XCTAssertTrue(sent.isEmpty, "the page was given the multisig by its own request")

        try sink.present(nil, shown: .sepolia)
        XCTAssertEqual(sink.presented, .active)
        XCTAssertEqual(sent, [[]], "the active account is not connected to this site")
        try sink.present(presented.multisigId, shown: .sepolia)
        XCTAssertEqual(sent, [[], [presented.wallet.address]])

        // Removing the multisig drops its grant and the selection; the store's refresh re-reads both.
        try presented.wallet.core.removeMultisig(id: presented.multisigId, confirmHistoryRemoval: true)
        sink.walletChanged(shown: .sepolia)
        XCTAssertEqual(sink.presented, .active)
        XCTAssertEqual(sent.last, [])
    }

    func testThresholdTwoIsSavedNotSent() async throws {
        let presented = try await presented()
        try connect(presented)
        let card = try invokeCard(presented)
        XCTAssertEqual(DappRequestSink.multisigThreshold(card.kind), 2)
        guard case let .multisigRead(read) = presented.sink.invoke(card, feeBalance: nil) else {
            XCTFail("above threshold 1 approving reads the multisig's authority first")
            return
        }
        XCTAssertEqual(presented.sink.invoking?.id, card.id, "the sheet stays up to show the outcome")
        let proposed = await presented.sink.propose(card, read: read, network: .sepolia)
        XCTAssertTrue(proposed.saved)
        let refusal = try error(proposed.settled)
        XCTAssertEqual(refusal["code"] as? Int, Self.unknownError)
        XCTAssertEqual(DappRequestSink.message(proposed.settled), "Multisig proposal saved. It was not submitted.")
        let stored = try presented.wallet.stored()
        XCTAssertEqual(stored.map(\.state), [.collecting], "the pending list shows the saved intent")
        XCTAssertEqual(presented.wallet.node.writes, 0)
    }

    /// Leave site mid-proposal withdraws the page: nothing is stored for it and nothing answers twice.
    func testLeavingMidProposalSavesNothing() async throws {
        let presented = try await presented()
        try connect(presented)
        let card = try invokeCard(presented)
        guard case let .multisigRead(read) = presented.sink.invoke(card, feeBalance: nil) else {
            XCTFail("above threshold 1 approving reads the multisig's authority first")
            return
        }
        presented.sink.pageGone()
        let proposed = await presented.sink.propose(card, read: read, network: .sepolia)
        XCTAssertTrue(proposed.settled.isEmpty, "the page left: nothing to answer")
        XCTAssertFalse(proposed.saved)
        XCTAssertTrue(try presented.wallet.stored().isEmpty)
        XCTAssertTrue(presented.sink.settleInvoke(card).isEmpty)
        XCTAssertEqual(presented.wallet.node.writes, 0)
    }

    func testThresholdOneRunsThePlan() async throws {
        let presented = try await presented(threshold: 1)
        try connect(presented)
        let card = try invokeCard(presented)
        XCTAssertEqual(DappRequestSink.multisigThreshold(card.kind), 1)
        guard case let .plan(plan) = presented.sink.invoke(card, feeBalance: nil) else {
            XCTFail("threshold 1 submits through a plan")
            return
        }
        let driver = SendDriver(plan: plan, network: presented.wallet.network, transport: presented.wallet.node)
        let reviewed = try await driver.run(from: .start)
        XCTAssertEqual(reviewed, .review)
        plan.cancel()
        let refusal = try error(presented.sink.settleInvoke(card))
        XCTAssertEqual(refusal["code"] as? Int, Self.userRefused)
        XCTAssertEqual(presented.wallet.node.writes, 0)
    }

    func testThresholdOneChangedSaysSo() async throws {
        let presented = try await presented(threshold: 1)
        try connect(presented)
        let card = try invokeCard(presented)
        presented.wallet.node.threshold = 2
        guard case let .plan(plan) = presented.sink.invoke(card, feeBalance: nil) else {
            XCTFail("threshold 1 submits through a plan")
            return
        }
        // The chain now reports a threshold of 2: one signature no longer suffices.
        let driver = SendDriver(plan: plan, network: presented.wallet.network, transport: presented.wallet.node)
        let step = try await driver.run(from: .start)
        guard case let .failed(failure) = step else {
            XCTFail("Expected a refusal, got \(step)")
            return
        }
        XCTAssertEqual(failure.code, .multisigAuthorityChanged)
        XCTAssertTrue(SendFailureText.message(failure).hasSuffix(SendCopy.failureMultisigAuthorityChanged))
        let settled = presented.sink.settleInvoke(card)
        XCTAssertEqual(DappRequestSink.message(settled), "This multisig changed since this request was reviewed.")
        XCTAssertEqual(presented.wallet.node.writes, 0)
    }

    func testUnreadableShowsNoAccount() async throws {
        let presented = try await presented()
        try connect(presented)
        let file = presented.wallet.directory.appendingPathComponent("multisig-dapp.json")
        try Data("not sealed".utf8).write(to: file)
        presented.sink.walletChanged(shown: .sepolia)
        XCTAssertEqual(presented.sink.presented, .unreadable)
        XCTAssertEqual(sent, [[]], "no account, and never the vault account behind the multisig")

        try presented.sink.present(nil, shown: .sepolia)
        XCTAssertEqual(presented.sink.presented, .active)
        XCTAssertNil(try presented.wallet.core.selectedMultisig())
    }
}
