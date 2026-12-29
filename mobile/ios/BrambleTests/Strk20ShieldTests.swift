@testable import Bramble
import BrambleCore
import XCTest

/// A self-paid shield against the offline fixture: the real core proves it, the shield plan's
/// checks and quote run on the same node, and nothing is broadcast unless the chain takes it.
@MainActor
final class Strk20ShieldTests: XCTestCase {
    private func shield(scenario: String) throws -> Strk20Shield {
        let core = try unlockedCore()
        // The core enforces the STRK20 capabilities itself: turn every write on, as the DEBUG switch does.
        try core.debugSetPrivacyCapabilities(capabilities: PrivacyWrites.all)
        let account = try XCTUnwrap(try core.ensureNetworkAccount(network: .mainnet))
        let network = try mainnet()
        let fixture = FixturePrivacyTransport(scenario: scenario)
        let model = Strk20Shield(
            core: core,
            network: network,
            account: account,
            token: try XCTUnwrap(network.tokens.first { $0.symbol == "STRK" }),
            transports: (fixture, fixture),
            track: { _ in /* The test closes the plan itself. */ },
            shielded: { /* Not observed. */ }
        )
        model.amount = "1"
        return model
    }

    /// A pool key ("0x7") that is not this account's viewing key: the core refuses it as a
    /// foreign registration before any review.
    func testAPoolKeyThatIsNotThisAccountsIsRefused() async throws {
        let model = try shield(scenario: "foreign")
        await model.review()
        guard case .failure(_, unknown: false, _) = model.stage else {
            XCTFail("expected a refusal, got \(model.stage)")
            return
        }
    }

    func testAFirstShieldActivatesAndReachesItsReview() async throws {
        let model = try shield(scenario: "unregistered")
        await model.review()
        guard case let .review(review) = model.stage else {
            XCTFail("expected the shield review, got \(model.stage)")
            return
        }
        XCTAssertTrue(review.activates)
        XCTAssertTrue(review.toSelf)
        XCTAssertEqual(review.tokenSymbol, "STRK")
        XCTAssertNotNil(review.transaction.fee)
        XCTAssertEqual(Strk20Activation.strk(fri: review.poolFeeFri), "6 STRK")
        model.close()
    }

    /// Leaving cancels the proof: a closed run shows nothing, and a new one reaches the review.
    func testLeavingCancelsTheProof() async throws {
        let model = try shield(scenario: "unregistered")
        let run = try XCTUnwrap(model.begin())
        XCTAssertNil(model.begin(), "a second tap while proving starts nothing")
        model.close()
        await run.value
        XCTAssertEqual(model.stage, .proving)
        model.edit()
        await model.begin()?.value
        guard case .review = model.stage else {
            XCTFail("a new attempt after leaving reaches the review, got \(model.stage)")
            return
        }
        model.close()
    }

    func testARefusedBroadcastIsNeverShielded() async throws {
        let model = try shield(scenario: "unregistered")
        await model.review()
        await model.confirm()
        guard case .failure = model.stage else {
            XCTFail("a refused write is not a shield, got \(model.stage)")
            return
        }
    }

    func testAnAmountTheCoreRefusesNeverProves() async throws {
        let model = try shield(scenario: "registered")
        model.amount = "abc"
        await model.review()
        guard case .failure(_, unknown: false, _) = model.stage else {
            XCTFail("expected a refusal, got \(model.stage)")
            return
        }
    }
}
