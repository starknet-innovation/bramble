@testable import Bramble
import BrambleCore
import XCTest

/// A shared account's private send and unshield (`MultisigStrk20Actions+Relay.swift`): the card
/// words and gates (the relay fee shown before Sign), the review over a real core with the
/// multisig's own key, Sign consuming it, Send and Refresh against stub sessions and the core's own
/// refusals, and Unlock anyway. Offline the CallSet compile is refused before it is held, so the
/// held → signed → proved → relayed legs are wallet-core's (`privacy/multisig_spend_tests.rs`,
/// `privacy/multisig_relay_tests.rs`). Nothing reaches a network.
@MainActor
final class MultisigStrk20SpendTests: XCTestCase {
    private let strkAmount = "1500000000000000000"
    private let fee = "6000000000000000000"

    private func card(_ kind: Strk20CallSetKind, offer: Strk20CallSetOffer = .share) throws -> Strk20CallSetReview {
        let strk = try strk()
        return Strk20CallSetReview(
            id: "x",
            accountId: "SN_MAIN:0x123",
            poolAddress: FixturePrivacyTransport.pool,
            kind: kind,
            tokenAddress: strk,
            amount: strkAmount,
            recipient: "0xb0b",
            threshold: 2,
            signed: 1,
            preparedHere: true,
            proofReady: false,
            feeTokenAddress: strk,
            feeAmount: fee,
            feeRecipient: "0x789",
            submitted: false,
            offer: offer,
            refresh: offer == .send
        )
    }

    func testEntriesOfferTransferAndWithdrawOnceRegistered() throws {
        let all = PrivacyCapabilities(canRegister: true, canShield: true, canSendPrivately: true, canUnshield: true)
        let entries = MultisigStrk20Actions.entries
        XCTAssertEqual(entries(.settled(registration: .registered), all, []), [.deposit, .transfer, .withdraw])
        XCTAssertEqual(entries(.settled(registration: .unregistered), all, []), [.register])
        let open = try card(.transfer)
        XCTAssertEqual(entries(.settled(registration: .registered), all, [open]), [.deposit, .withdraw])
        let sendOnly = PrivacyCapabilities(
            canRegister: false, canShield: false, canSendPrivately: true, canUnshield: false
        )
        XCTAssertEqual(entries(.settled(registration: .registered), sendOnly, []), [.transfer])
    }

    func testRelayCardsShowTheFeeAsTheExtensionDecodesIt() throws {
        let network = try mainnet()
        let pad = { (digits: String) in "0x" + String(repeating: "0", count: 64 - digits.count) + digits }
        let head = ["Account \(pad("123"))", "Network \(network.name)"]
        let lines = { (card: Strk20CallSetReview) in
            MultisigStrk20CardText.lines(card, network: network, address: "0x123")
        }
        // Collecting: the calls' fee withdrawal, as `reviewMultisigStrk20Calls` decodes it.
        let collecting = try card(.transfer)
        XCTAssertEqual(MultisigStrk20CardText.title(collecting), "Privacy pool · compile_actions")
        XCTAssertEqual(lines(collecting), head + ["Send 1.5 STRK to \(pad("b0b"))", "Withdraw 6 STRK to \(pad("789"))"])
        // Proved here: the relay's own review (`reviewMultisigStrk20Relay`).
        let proved = try card(.transfer, offer: .send)
        XCTAssertEqual(MultisigStrk20CardText.title(proved), "Privacy pool · apply_actions")
        XCTAssertEqual(lines(proved), head + ["Send 1.5 STRK to \(pad("b0b"))", "Relay fee 6 STRK"])
        var home = try card(.withdraw, offer: .send)
        home.recipient = "0x123"
        XCTAssertEqual(lines(home).suffix(2), ["Withdraw 1.5 STRK to this multisig", "Relay fee 6 STRK"])
        // A fee in a token this network does not bundle is not shown, so nothing is offered.
        var unknown = collecting
        unknown.feeTokenAddress = "0x5ec0e7"
        XCTAssertNil(MultisigStrk20CardText.fee(unknown, network: network))
        XCTAssertEqual(lines(unknown).count, 3)
        let all = PrivacyCapabilities(canRegister: true, canShield: true, canSendPrivately: true, canUnshield: true)
        XCTAssertFalse(MultisigStrk20Actions.writes(unknown, capabilities: all, network: network))
        XCTAssertTrue(MultisigStrk20Actions.writes(collecting, capabilities: all, network: network))
    }

    func testARelayContinuesOnlyToItsProof() throws {
        var ready = try card(.withdraw)
        ready.signed = 2
        XCTAssertTrue(MultisigStrk20Actions.continues(ready))
        ready.proofReady = true
        XCTAssertFalse(MultisigStrk20Actions.continues(ready), "proved: the card offers Send, never a proposal")
        ready.proofReady = false
        ready.preparedHere = false
        XCTAssertFalse(MultisigStrk20Actions.continues(ready), "a co-owner's request")
    }

    func testUnitsAreTheReviewsTokenAmount() {
        let units = MultisigStrk20Actions.units
        XCTAssertEqual(units(strkAmount, 18), "1.5")
        XCTAssertEqual(units("5", 18), "0.000000000000000005")
        XCTAssertEqual(units("7000000", 6), "7")
        XCTAssertEqual(units("0", 6), "0")
    }

    func testSubmitRelaysOnceAndAnAbandonedWriteIsUnknown() async throws {
        let driver = Strk20ProofDriver(
            endpoint: RpcEndpoint(network: try mainnet(), transport: UnreachableNode()),
            network: .mainnet,
            privacy: CountingPrivacy()
        )
        let execute = Strk20SpendStep.relayExecute(
            id: 1, url: "https://example.invalid/", body: Data(), deadlineMs: 0, maxResponseBytes: 1
        )
        let sent = StubSubmission([.proof(step: .wait(delayMs: 0)), execute, .submitted(transactionHash: "0xabc")])
        guard case .submitted("0xabc") = try await driver.submit(sent) else {
            XCTFail("expected the hash")
            return
        }
        XCTAssertEqual(sent.replies, 3, "start, the window wait, the write's answer")
        // A refusal after the write was handed off may already be on chain.
        let lost = StubSubmission([execute])
        guard case .outcomeUnknown = try await driver.submit(lost) else {
            XCTFail("expected unknown")
            return
        }
        // A refusal before it is the core's.
        let refused = StubSubmission([.proof(step: .wait(delayMs: 0))])
        do {
            _ = try await driver.submit(refused)
            XCTFail("the core refused")
        } catch {
            XCTAssertTrue(error is Strk20ProofError)
        }
    }

    func testRefreshIsFreshUntilTheCoreForgetsTheProof() async throws {
        let driver = Strk20ProofDriver(
            endpoint: RpcEndpoint(network: try mainnet(), transport: UnreachableNode()),
            network: .mainnet,
            privacy: CountingPrivacy()
        )
        let fresh = try await driver.refresh(StubRefresh([.wait(delayMs: 0)], end: nil))
        XCTAssertTrue(fresh)
        do {
            _ = try await driver.refresh(StubRefresh([], end: .HeldProofExpired))
            XCTFail("expired")
        } catch Strk20ProofError.HeldProofExpired {
            // The core forgot it; the card reviews the action again.
        }
    }

    /// Transfer and Withdraw review with the relay fee over the real core and the multisig's own
    /// key; Sign consumes the review (`confirmMultisig`) and compiles the CallSet. Offline, the
    /// compiler refuses the fixture's discovery before anything is held or proved (wallet-core's
    /// `a_multisig_spend_holds_its_callset_with_the_frozen_fee` covers held → signed → resumed),
    /// and the refusal reads the extension's fallback, never the core's text.
    func testASendAndAnUnshieldReviewWithTheRelayFeeThenSignConsumesTheReview() async throws {
        let setup = try await MultisigStrk20Setup.make()
        let pool = MultisigPoolPrivacy()
        _ = try await strk20ShareKey(setup, service: pool)
        try pool.learnKey()
        let own = try strk20Actions(setup, privacy: pool)
        for (kind, recipient) in [
            (Strk20CallSetKind.transfer, MultisigPoolPrivacy.recipient),
            (.withdraw, MultisigStrk20Setup.multisigAddress)
        ] {
            own.review(kind, token: try strk(), amount: "1", recipient: recipient)
            await own.task?.value
            XCTAssertFalse(own.failed, own.result ?? "")
            let review = try XCTUnwrap(own.spend?.review)
            XCTAssertEqual(review.kind, kind == .transfer ? .privateSend : .unshield)
            XCTAssertEqual([review.amount, review.feeAmount, review.feeSymbol], ["1", "6", "STRK"])
            XCTAssertEqual(review.withdrawalIsPublic, kind == .withdraw)

            own.confirmSpend()
            await own.task?.value
            XCTAssertNil(own.spend, "the review is consumed once")
            XCTAssertTrue(own.failed)
            XCTAssertEqual(own.result, MultisigSetupCopy.strk20PrepareFailed)
            XCTAssertEqual(pool.proverPosts, 0)
            XCTAssertEqual(own.cards, [])
        }
    }

    /// An unbundled token, and a recipient that is not an address, are refused before any review.
    func testARefusedPreparationReadsTheExtensionsLine() async throws {
        let setup = try await MultisigStrk20Setup.make()
        let pool = MultisigPoolPrivacy()
        _ = try await strk20ShareKey(setup, service: pool)
        try pool.learnKey()
        let own = try strk20Actions(setup, privacy: pool)
        own.review(.transfer, token: try strk(), amount: "1", recipient: "not an address")
        await own.task?.value
        XCTAssertTrue(own.failed)
        XCTAssertEqual(own.result, FriendlyError.message(SendCopy.invalidRecipient))
        XCTAssertNil(own.spend)
    }

    /// Send and Refresh on a request with no proof here reach neither the window nor the relay.
    func testSendAndRefreshWithoutAProofAreRefused() async throws {
        let setup = try await MultisigStrk20Setup.make()
        let pool = MultisigPoolPrivacy()
        let own = try strk20Actions(setup, privacy: pool)
        var unknown = try card(.transfer, offer: .send)
        unknown.id = "\(setup.multisigId):0x1"
        own.send(unknown)
        await own.task?.value
        XCTAssertTrue(own.failed)
        XCTAssertFalse(own.sending, "the run ended")
        own.refresh(unknown)
        await own.task?.value
        XCTAssertTrue(own.failed)
        XCTAssertEqual(pool.relayExecutes, 0)
        XCTAssertFalse(own.unlockOffered)
    }

    func testUnlockAnywayWithNothingHeld() async throws {
        let setup = try await MultisigStrk20Setup.make()
        let own = try strk20Actions(setup)
        own.unlockAnyway()
        await own.task?.value
        XCTAssertFalse(own.failed, own.result ?? "")
        XCTAssertEqual(own.result, PrivacyCopy.unlockNone)
    }

    private func strk() throws -> String {
        try XCTUnwrap(try mainnet().tokens.first { $0.symbol == "STRK" }).address
    }
}

/// The offline privacy fixture (`registered`), with this multisig registered under its own shared
/// key: unregistered at first, so the key section's balance read shows the service the viewing key
/// in a discovery body (as it legitimately does); `learnKey` reads its public half through a
/// scratch core's private-key import, and the pool's registration read answers that from then on.
/// Counts prover posts and paymaster writes.
final class MultisigPoolPrivacy: PrivacyTransport, RpcTransport, @unchecked Sendable {
    private let fixture = FixturePrivacyTransport(scenario: "registered")
    /// A private send's recipient, registered under a real Stark public key (the published
    /// phrase's first Mainnet pool key) so a channel to it can be opened.
    static let recipient = "0xb0b"
    private static let recipientKey = "0x486e390c5f5acfc53d256ea63b101dcf165af422bdc56bb5ea829ee1507a459"
    /// The pinned Argent Multisig 0.2 class, deployed at the multisig's address.
    private static let argentMultisigClass = "0x07aeca3456816e3b833506d7cc5c1313d371fbdb0ae95ee70af72a4ddbf42594"
    private let lock = NSLock()
    private var provers = 0
    private var executes = 0
    private var scalar: String?
    private var poolKey: String?

    var proverPosts: Int { lock.withLock { provers } }
    var relayExecutes: Int { lock.withLock { executes } }
    private static let httpOK = 200

    /// Reads the multisig's public key from the viewing key seen so far.
    func learnKey() throws {
        let seen = try XCTUnwrap(lock.withLock { scalar }, "no discovery body carried the viewing key")
        let scratch = try unlockedCore()
        let key = try scratch.importPrivateKey(network: .mainnet, privateKey: seen).publicKey
        lock.withLock { poolKey = key }
    }

    func post(_ body: Data, to url: URL) throws -> (status: Int, body: Data) {
        let text = String(bytes: body, encoding: .utf8) ?? ""
        if let range = text.range(of: #""viewing_key":"(0x[0-9a-fA-F]+)""#, options: .regularExpression) {
            let member = text[range].dropFirst(#""viewing_key":""#.count).dropLast()
            lock.withLock { scalar = String(member) }
        }
        lock.withLock {
            if url.path.hasSuffix("/prover") { provers += 1 }
            if text.contains("paymaster_executeTransaction") { executes += 1 }
        }
        if url.path.hasSuffix("/v1/sync/incoming_state") { return (Self.httpOK, Data(Self.incoming.utf8)) }
        return try fixture.post(body, to: url)
    }

    /// One private 10 STRK note whose id binds its channel key, token and index, recorded from the
    /// extension (wallet-core `tests/fixtures/extension-strk20-jobs.jsonl`), at the fixture's block.
    private static let incoming = """
    {"block_ref":7000,"cursor":{"channel_discovery_complete":true},
    "channels":[{"channel_key":"0x6bf87b3422fb794b0a5a4997bb4c4caf6e4c467bc26f3d827ecf7fd593d4887",
    "sender_addr":"0x3fa78c2861131190760b151f3ee110f473940eca3fec8cc423ecc307b5241a3"}],
    "notes":[{"amount":"10000000000000000000","block_number":7,"index":0,
    "note_id":"0x63e4426572932ab786b9b70e49cdd451f567a32eb6f3919debf2af7773de6d0",
    "salt":"365481479191044756535197364985200647",
    "sender_addr":"0x3fa78c2861131190760b151f3ee110f473940eca3fec8cc423ecc307b5241a3",
    "token":"0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d"}],
    "subchannels":[]}
    """

    func post(_ body: String, to url: URL, write: Bool) throws -> String {
        let request = try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] ?? [:]
        let call = (request["params"] as? [String: Any])?["request"] as? [String: Any]
        let same = MultisigStrk20CardText.same
        let params = request["params"] as? [String: Any]
        let result: Any
        if request["method"] as? String == "starknet_getClassHashAt",
           (params?["contract_address"] as? String).map({ same($0, MultisigStrk20Setup.multisigAddress) }) == true {
            result = Self.argentMultisigClass
        } else if request["method"] as? String == "starknet_call",
                  let pool = call?["contract_address"] as? String, same(pool, FixturePrivacyTransport.pool),
                  let subject = (call?["calldata"] as? [String])?.first {
            if same(subject, MultisigStrk20Setup.multisigAddress) {
                // Unregistered until the key is learnt, then registered under it.
                result = [lock.withLock { poolKey } ?? "0x0"]
            } else if same(subject, Self.recipient) {
                result = [Self.recipientKey]
            } else {
                return try fixture.post(body, to: url, write: write)
            }
        } else {
            return try fixture.post(body, to: url, write: write)
        }
        let reply: [String: Any] = ["jsonrpc": "2.0", "id": request["id"] ?? 0, "result": result]
        return String(bytes: try JSONSerialization.data(withJSONObject: reply), encoding: .utf8) ?? ""
    }
}

/// A relay submission answering `steps` in turn, then refusing; counts the replies it was given.
private final class StubSubmission: Strk20RelaySubmissionProtocol, @unchecked Sendable {
    private var steps: [Strk20SpendStep]
    private(set) var replies = 0

    init(_ steps: [Strk20SpendStep]) { self.steps = steps }

    func advance(reply _: PrivacyReply) throws -> Strk20SpendStep {
        replies += 1
        guard !steps.isEmpty else { throw Strk20ProofError.Refused }
        return steps.removeFirst()
    }
}

/// A proof refresh asking `steps` in turn, then ending fresh (`end` nil) or with `end`.
private final class StubRefresh: Strk20ProofRefreshProtocol, @unchecked Sendable {
    private var steps: [Strk20ProofStep]
    private let end: Strk20ProofError?

    init(_ steps: [Strk20ProofStep], end: Strk20ProofError?) {
        self.steps = steps
        self.end = end
    }

    func advance(reply _: PrivacyReply) throws -> Strk20ProofStep? {
        if !steps.isEmpty { return steps.removeFirst() }
        if let end { throw end }
        return nil
    }
}
