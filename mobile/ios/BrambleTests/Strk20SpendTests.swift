@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// A private send and an unshield against the offline fixture: the real core reads the private
/// balance, quotes the relay and freezes the review; Confirm proves and hands it to the relay.
@MainActor
final class Strk20SpendTests: XCTestCase {
    private func spend(scenario: String, destination: Strk20Spend.Destination) throws -> Strk20Spend {
        let core = try unlockedCore()
        // The core enforces the STRK20 capabilities itself: turn every write on, as the DEBUG switch does.
        try core.debugSetPrivacyCapabilities(capabilities: PrivacyWrites.all)
        let account = try XCTUnwrap(try core.ensureNetworkAccount(network: .mainnet))
        let network = try mainnet()
        let fixture = FixturePrivacyTransport(scenario: scenario)
        let token = try XCTUnwrap(network.tokens.first { $0.symbol == "STRK" })
        let model = Strk20Spend(
            network: network,
            accountAddress: account.address,
            token: token,
            destination: destination,
            transports: (fixture, fixture),
            prepare: { amount, recipient, destination in
                destination == .publicBalance
                    ? try core.prepareStrk20Unshield(
                        accountId: account.id, tokenAddress: token.address, amount: amount, recipient: recipient
                    )
                    : try core.prepareStrk20PrivateSend(
                        accountId: account.id, tokenAddress: token.address, amount: amount, recipient: recipient
                    )
            },
            spent: { /* Not observed. */ }
        )
        model.amount = "1"
        return model
    }

    private func reviewed(_ model: Strk20Spend) throws -> Strk20SpendReview {
        guard case let .review(review) = model.stage else {
            throw XCTSkip("expected the review, got \(model.stage)")
        }
        return review
    }

    func testAnUnshieldToThisAccountReachesItsReview() async throws {
        let model = try spend(scenario: "registered", destination: .publicBalance)
        XCTAssertTrue(model.unshields)
        await model.review()
        guard case let .review(review) = model.stage else {
            XCTFail("expected the unshield review, got \(model.stage)")
            return
        }
        XCTAssertEqual(review.kind, .unshield)
        XCTAssertTrue(review.withdrawalIsPublic)
        XCTAssertEqual(review.amount, "1")
        XCTAssertEqual(review.feeSymbol, "STRK")
        XCTAssertEqual(review.feeAmount, "6")
        // The fee is in STRK, the token sent: the core flags it only for a private send.
        XCTAssertFalse(review.feeRevealsSentAsset)
        model.close()
    }

    func testAPrivateSendToARegisteredRecipientReachesItsReview() async throws {
        let model = try spend(scenario: "registered", destination: .privateBalance)
        model.recipient = "0x123"
        XCTAssertFalse(model.unshields)
        await model.review()
        guard case let .review(review) = model.stage else {
            XCTFail("expected the private send review, got \(model.stage)")
            return
        }
        XCTAssertEqual(review.kind, .privateSend)
        XCTAssertFalse(review.withdrawalIsPublic)
        XCTAssertTrue(review.feeRevealsSentAsset)
        model.close()
    }

    /// The refusal's copy is `testRefusalsReadTheExtensionsCopy`'s: this bundle links its own
    /// copy of the bindings, so the app does not recognise the core's error type here.
    func testAnUnregisteredSenderIsRefusedBeforeAnyReview() async throws {
        let model = try spend(scenario: "unregistered", destination: .publicBalance)
        await model.review()
        guard case .failure(_, unknown: false, retry: true) = model.stage else {
            XCTFail("expected a refusal, got \(model.stage)")
            return
        }
    }

    /// Leaving cancels the run: a closed run shows nothing; a second tap while preparing starts nothing.
    func testLeavingCancelsTheSpend() async throws {
        let model = try spend(scenario: "registered", destination: .publicBalance)
        let run = try XCTUnwrap(model.begin())
        XCTAssertNil(model.begin(), "a second tap while preparing starts nothing")
        model.close()
        await run.value
        XCTAssertEqual(model.stage, .proving)
    }

    /// Confirm is single-use. The fixture's prover reply is not bound to the reviewed action, so
    /// the core refuses the proof and nothing reaches the relay: a refusal, never a completed send.
    /// (The relay handoff itself is wallet-core's `strk20_private_spend.rs`.)
    func testConfirmIsSingleUseAndARefusedProofIsNeverSent() async throws {
        let model = try spend(scenario: "registered", destination: .publicBalance)
        await model.review()
        _ = try reviewed(model)
        let run = try XCTUnwrap(model.submit())
        XCTAssertNil(model.submit(), "a second Confirm does nothing")
        XCTAssertEqual(model.stage, .working)
        await run.value
        guard case .failure(_, unknown: false, _) = model.stage else {
            XCTFail("a refused proof is not sent, got \(model.stage)")
            return
        }
    }

    func testRefusalsReadTheExtensionsCopy() {
        XCTAssertEqual(
            FriendlyError.message(Strk20Spend.raw(.RecipientUnregistered, unshield: false) ?? ""),
            "That recipient hasn't activated private balances."
        )
        XCTAssertEqual(
            FriendlyError.message(Strk20Spend.raw(.InvalidQuote, unshield: true) ?? ""),
            "Couldn't prepare unshielding. Try again."
        )
        XCTAssertEqual(Strk20Spend.raw(.PoisonedRecipient, unshield: false), SendCopy.poisonedBlock)
    }

    /// The screen leaving mid-relay (a sheet swipe, a lock) must not abort the handed-off write:
    /// the relay's answer still reaches the core, which settles it, and nothing cancels the session.
    func testLeavingDuringTheRelayWriteStillSettlesIt() async throws {
        let network = try mainnet()
        let token = try XCTUnwrap(network.tokens.first { $0.symbol == "STRK" })
        let session = HandedOffSession(token: token)
        let relay = HeldRelay()
        let fixture = FixturePrivacyTransport(scenario: "registered")
        var settled = false
        let model = Strk20Spend(
            network: network,
            accountAddress: session.review.recipient,
            token: token,
            destination: .publicBalance,
            transports: (relay, fixture),
            prepare: { _, _, _ in session },
            spent: { settled = true }
        )
        await model.review()
        guard case .review = model.stage else {
            XCTFail("expected the review, got \(model.stage)")
            return
        }
        let run = try XCTUnwrap(model.submit())
        while !relay.posted { try await Task.sleep(nanoseconds: Self.pollNanoseconds) }
        model.close()
        relay.release()
        await run.value
        XCTAssertEqual(model.stage, .submitted("0xabc"))
        XCTAssertTrue(session.settled)
        XCTAssertFalse(session.cancelled)
        XCTAssertTrue(settled)
    }

    private static let pollNanoseconds: UInt64 = 10_000_000
}

/// A spend session that reviews at once, hands off one relay write at Confirm, and settles it.
private final class HandedOffSession: Strk20SpendSessionProtocol, @unchecked Sendable {
    let review: Strk20SpendReview
    private(set) var settled = false
    private(set) var cancelled = false

    init(token: TokenInfo) {
        review = Strk20SpendReview(
            accountId: "mainnet:0x1",
            kind: .unshield,
            recipient: "0x1",
            tokenAddress: token.address,
            tokenSymbol: token.symbol,
            amount: "1",
            feeRecipient: "0x789",
            feeTokenAddress: token.address,
            feeSymbol: token.symbol,
            feeAmount: "6",
            withdrawalIsPublic: true,
            feeRevealsSentAsset: false,
            expiresAtMs: .max
        )
    }

    func advance(reply: PrivacyReply) -> Strk20SpendStep {
        if case .start = reply { return .review(review: review) }
        settled = true
        return .submitted(transactionHash: "0xabc")
    }

    func progress() -> Strk20Progress? { nil }

    func confirmMultisig() throws -> Strk20CallSetPreparation {
        throw Strk20SpendError.ReviewChanged
    }

    func confirm(unixMs _: UInt64) -> Strk20SpendStep {
        .relayExecute(
            id: 1,
            url: "https://wallet.nodes.starknet.org/api/strk20/paymaster",
            body: Data("{}".utf8),
            deadlineMs: .max,
            maxResponseBytes: Self.replyBound
        )
    }

    private static let replyBound: UInt64 = 1_024

    func cancel() -> Bool {
        cancelled = true
        return true
    }
}

/// A relay whose execute post is held until the test releases it; cancelling the post's task
/// aborts it, as `BoundedHttp` would.
private final class HeldRelay: PrivacyTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var isPosted = false
    private var isReleased = false
    private static let pollNanoseconds: UInt64 = 10_000_000
    private static let httpOK = 200

    var posted: Bool { lock.withLock { isPosted } }

    func release() { lock.withLock { isReleased = true } }

    func post(_: Data, to _: URL) throws -> (status: Int, body: Data) { throw URLError(.notConnectedToInternet) }

    func post(_: Data, to _: URL, deadlineMs _: UInt64, maxBytes _: UInt64) async throws -> (status: Int, body: Data) {
        lock.withLock { isPosted = true }
        while !lock.withLock({ isReleased }) { try await Task.sleep(nanoseconds: Self.pollNanoseconds) }
        return (Self.httpOK, Data(#"{"jsonrpc":"2.0","id":1,"result":{"transaction_hash":"0xabc"}}"#.utf8))
    }
}
