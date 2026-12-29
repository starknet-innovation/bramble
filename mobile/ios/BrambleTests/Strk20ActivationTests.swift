@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// Activation end to end against the offline fixture: the real core proves, the review reads the
/// pool fee, and Confirm reaches Registered only when the chain accepts. Nothing leaves the test.
@MainActor
final class Strk20ActivationTests: XCTestCase {
    private static let pool = "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a"

    private func activation(
        accepting: Bool,
        registered: @escaping () async -> Void = { /* Not observed. */ }
    ) throws -> Strk20Activation {
        let core = try unlockedCore()
        // The core enforces the STRK20 capabilities itself: turn every write on, as the DEBUG switch does.
        try core.debugSetPrivacyCapabilities(capabilities: PrivacyWrites.all)
        let account = try XCTUnwrap(try core.ensureNetworkAccount(network: .mainnet))
        let fixture = FixturePrivacyTransport(scenario: "unregistered")
        let rpc: RpcTransport = accepting ? AcceptingNode(base: fixture, core: core, accountId: account.id) : fixture
        let reading = PrivacyState(
            network: .mainnet,
            accountId: account.id,
            registration: .unregistered,
            balances: [],
            poolFeeFri: "0x53444835ec580000",
            poolAddress: Self.pool
        )
        return try Strk20Activation(
            core: core,
            network: mainnet(),
            account: account,
            transports: (fixture, rpc),
            reading: reading,
            track: { _ in /* The test closes the plan itself. */ },
            registered: registered
        )
    }

    func testTheReviewQuotesTheNetworkFee() async throws {
        let model = try activation(accepting: false)
        await model.start()
        guard case let .review(review) = model.stage else {
            XCTFail("expected the review, got \(model.stage)")
            return
        }
        XCTAssertNotNil(review.maxFee)
        XCTAssertEqual(review.pool, Self.pool)
        XCTAssertEqual(review.network, "Mainnet")
        XCTAssertTrue(review.canConfirm)
        model.close()
    }

    func testARefusedBroadcastIsNeverRegistered() async throws {
        let model = try activation(accepting: false)
        await model.start()
        await model.confirm()
        guard case .failure = model.stage else {
            XCTFail("a refused write is not Registered, got \(model.stage)")
            return
        }
    }

    func testAnAcceptedRegistrationIsRegisteredAndReReadsBalances() async throws {
        let reread = expectation(description: "private balances re-read")
        let model = try activation(accepting: true) { reread.fulfill() }
        await model.start()
        await model.confirm()
        XCTAssertEqual(model.stage, .success)
        await fulfillment(of: [reread], timeout: 1)
    }

    /// Leaving cancels the proof session: a closed run shows nothing, and the core takes a new one.
    func testLeavingCancelsTheProof() async throws {
        let model = try activation(accepting: false)
        let run = model.begin()
        model.close()
        await run.value
        XCTAssertEqual(model.stage, .proving)
        await model.begin().value
        guard case .review = model.stage else {
            XCTFail("a new attempt after leaving reaches the review, got \(model.stage)")
            return
        }
        model.close()
    }

    func testRefusalsReadTheExtensionCopy() {
        func message(_ error: Strk20ProofError) -> String { FriendlyError.message(Strk20Activation.raw(error) ?? "") }
        XCTAssertTrue(message(.Maturity(error: .Stranded)).contains("Unlock private transactions"))
        XCTAssertFalse(Strk20Activation.retries(Strk20ProofError.Maturity(error: .Stranded)))
        XCTAssertTrue(Strk20Activation.retries(Strk20ProofError.Maturity(error: .Unresolved)))
        XCTAssertNotEqual(message(.Maturity(error: .Unresolved)), message(.Maturity(error: .Stranded)))
        XCTAssertEqual(message(.Privacy(error: .Locked)), message(.Send(error: .Locked)))
        XCTAssertNotEqual(message(.Privacy(error: .LedgerAccount)), FriendlyErrorRules.unexpectedFallback)
        XCTAssertEqual(message(.InvalidShieldAmount(reason: .tooManyDecimals)), SendCopy.amountTooManyDecimals)
        XCTAssertEqual(message(.ShieldChanged), "Private balances changed. Review the shield again.")
    }

    func testPoolFeeAndProgressCopy() {
        XCTAssertEqual(Strk20Activation.decimal(hex: "0x53444835ec580000"), "6000000000000000000")
        let max = "340282366920938463463374607431768211455"
        XCTAssertEqual(Strk20Activation.decimal(hex: "0xffffffffffffffffffffffffffffffff"), max)
        XCTAssertNil(Strk20Activation.decimal(hex: "12"))
        XCTAssertNil(Strk20Activation.strk(fri: "0x0"))
        XCTAssertEqual(Strk20Activation.strk(fri: "0x1550f7dca70000"), "0.006 STRK")
        let proving = Strk20Progress(phase: .proving, attempt: 2, attempts: 3)
        XCTAssertEqual(ActivationView.progressText(proving, elapsed: 72), "Proving (attempt 2 of 3) · 1 min 12 s")
        let first = Strk20Progress(phase: .buildingProofRequest, attempt: 1, attempts: 1)
        XCTAssertEqual(ActivationView.progressText(first, elapsed: 5), "Building the proof request · 5 s")
        XCTAssertEqual(ActivationView.liveness(nil, elapsed: 5, hint: "Hint"), "Hint")
    }
}

/// The privacy fixture, plus a chain that takes the one invoke and accepts it (as
/// `FixtureSendTransport` does for Send): the hash is the one the core recorded before the write.
private struct AcceptingNode: RpcTransport {
    let base: FixturePrivacyTransport
    let core: WalletCore
    let accountId: String

    func post(_ body: String, to url: URL, write: Bool) async throws -> String {
        let request = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
        let id = request["id"] ?? 0
        let result: Any
        switch request["method"] as? String {
        case "starknet_addInvokeTransaction":
            result = ["transaction_hash": try XCTUnwrap(try core.activity(accountId: accountId).first?.hash)]

        case "starknet_getTransactionStatus":
            result = ["finality_status": "ACCEPTED_ON_L2", "execution_status": "SUCCEEDED"]

        default:
            return try await base.post(body, to: url, write: write)
        }
        let data = try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": id, "result": result])
        return String(decoding: data, as: UTF8.self)
    }
}
