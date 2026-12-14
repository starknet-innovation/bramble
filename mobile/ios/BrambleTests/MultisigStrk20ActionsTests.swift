@testable import Bramble
import BrambleCore
import XCTest

/// A shared account's private actions (`MultisigStrk20Actions`) over two real cores on Mainnet, the
/// canned authority node, the recording relay, and the offline privacy fixture as service and pool
/// node: Register to the held CallSet, its share, a co-owner's sign and share back, and Continue up
/// to the prover. The fixture's placeholder proof is not bound to the multisig's shared key, so the
/// core refuses it: the proof → intent leg is wallet-core's (`privacy/callsets_tests.rs`). Nothing
/// reaches a network.
@MainActor
final class MultisigStrk20ActionsTests: XCTestCase {
    private func actions(
        _ setup: MultisigStrk20Setup,
        core: WalletCore? = nil,
        signer: String? = nil,
        relays: RelayTransport = StubRelayTransport(events: []),
        privacy: CountingPrivacy = CountingPrivacy()
    ) throws -> MultisigStrk20Actions {
        let account = signer ?? setup.ownSigner
        return MultisigStrk20Actions(
            core: core ?? setup.core,
            network: try mainnet(),
            multisigId: setup.multisigId,
            rpc: setup.node,
            relays: relays,
            privacy: (privacy, privacy),
            signers: { [account] },
            publishing: { _ in
                // Untracked: no store to lock.
            }
        )
    }

    /// Creates the key on this wallet and shares it with the co-owner; returns the wraps published.
    private func shareKey(_ setup: MultisigStrk20Setup) async throws -> [String] {
        let relay = RecordingRelay()
        let service = FixturePrivacyTransport(scenario: "unregistered")
        let key = MultisigStrk20Key(
            core: setup.core,
            network: try mainnet(),
            multisigId: setup.multisigId,
            rpc: setup.node,
            relays: relay,
            privacy: (service, service),
            preferences: { TokenPreferences(persisted: nil) },
            persist: { /* Nothing to save. */ },
            publishing: { _ in /* Untracked. */ }
        )
        key.create()
        await key.task?.value
        key.share()
        await key.task?.value
        XCTAssertFalse(key.failed, key.result ?? "")
        return relay.events
    }

    /// `core`'s coordination sync over `events`, as the "Check for updates" button runs it.
    private func sync(_ core: WalletCore, _ setup: MultisigStrk20Setup, events: [String]) async throws {
        let now = UInt64(Date().timeIntervalSince1970)
        let plan = try core.coordinationSyncBegin(multisigId: setup.multisigId, now: now)
        StubRelayTransport(events: events).sync(plan, policy: try core.relayPolicy())
        var step = try core.coordinationSyncOpen(plan: plan, tokens: TokenPreferences(persisted: nil))
        while case let .read(read) = step {
            _ = try await ChainReads.multisig(on: mainnet(), via: setup.node) { read } status: { $0.status() }
            step = try core.coordinationSyncImport(plan: plan, read: read)
        }
    }

    func testEntriesFollowTheReadingAndTheCapabilities() {
        let all = PrivacyCapabilities(canRegister: true, canShield: true, canSendPrivately: false, canUnshield: false)
        let none = PrivacyCapabilities(
            canRegister: false, canShield: false, canSendPrivately: false, canUnshield: false
        )
        let entries = MultisigStrk20Actions.entries
        XCTAssertEqual(entries(.settled(registration: .unregistered), all, []), [.register])
        XCTAssertEqual(entries(.settled(registration: .registered), all, []), [.deposit])
        XCTAssertEqual(entries(.loading, all, []), [])
        XCTAssertEqual(entries(.settled(registration: .unregistered), none, []), [])
        XCTAssertEqual(entries(.settled(registration: .registered), none, []), [])
    }

    func testACardsControlFollowsItsKindsCapability() {
        let writes = MultisigStrk20Actions.writes
        let registerOnly = PrivacyCapabilities(
            canRegister: true, canShield: false, canSendPrivately: true, canUnshield: true
        )
        XCTAssertTrue(writes(.register, registerOnly))
        XCTAssertFalse(writes(.deposit, registerOnly))
        let shieldOnly = PrivacyCapabilities(
            canRegister: false, canShield: true, canSendPrivately: true, canUnshield: true
        )
        XCTAssertTrue(writes(.deposit, shieldOnly))
        XCTAssertFalse(writes(.register, shieldOnly))
        // A relayed send or unshield also signs a fee withdrawal the card does not show.
        XCTAssertFalse(writes(.transfer, registerOnly))
        XCTAssertFalse(writes(.withdraw, registerOnly))
    }

    func testAnOpenRequestHidesItsEntry() throws {
        let all = PrivacyCapabilities(canRegister: true, canShield: true, canSendPrivately: false, canUnshield: false)
        let entries = MultisigStrk20Actions.entries
        var card = try review(kind: .register)
        XCTAssertEqual(entries(.settled(registration: .unregistered), all, [card]), [])
        card.submitted = true
        XCTAssertEqual(entries(.settled(registration: .unregistered), all, [card]), [.register])
        card.kind = .deposit
        card.submitted = false
        XCTAssertEqual(entries(.settled(registration: .registered), all, [card]), [])
    }

    func testProposedKindsAreTheLiveAccountIntents() {
        XCTAssertEqual(MultisigStrk20Actions.proposedKinds([]), [])
    }

    private func review(kind: Strk20CallSetKind) throws -> Strk20CallSetReview {
        let strk = try XCTUnwrap(try mainnet().tokens.first { $0.symbol == "STRK" })
        return Strk20CallSetReview(
            id: "x",
            accountId: "SN_MAIN:0x123",
            poolAddress: FixturePrivacyTransport.pool,
            kind: kind,
            tokenAddress: strk.address,
            amount: "1500000000000000000",
            recipient: nil,
            threshold: 2,
            signed: 1,
            preparedHere: true,
            proofReady: false,
            feeTokenAddress: nil,
            feeAmount: nil,
            feeRecipient: nil,
            submitted: false,
            offer: .share,
            refresh: false
        )
    }

    func testCardLinesAreTheExtensionsReview() throws {
        let network = try mainnet()
        let card = try review(kind: .deposit)
        XCTAssertEqual(MultisigStrk20CardText.lines(card, network: network, address: "0x123"), [
            "Account 0x" + String(repeating: "0", count: 61) + "123",
            "Network \(network.name)",
            "Deposit 1.5 STRK"
        ])
        var moved = card
        moved.kind = .transfer
        moved.recipient = "0x123"
        XCTAssertEqual(
            MultisigStrk20CardText.lines(moved, network: network, address: "0x123").last,
            "Keep 1.5 STRK in this multisig"
        )
        moved.kind = .withdraw
        moved.recipient = "0xb0b"
        XCTAssertEqual(
            MultisigStrk20CardText.lines(moved, network: network, address: "0x123").last,
            "Withdraw 1.5 STRK to 0x" + String(repeating: "0", count: 61) + "b0b"
        )
        var register = card
        register.kind = .register
        XCTAssertEqual(
            MultisigStrk20CardText.lines(register, network: network, address: "0x123").last,
            "Register this multisig's private balance"
        )
        XCTAssertFalse(MultisigStrk20Actions.continues(card), "one signature short of two")
        var ready = card
        ready.signed = 2
        XCTAssertTrue(MultisigStrk20Actions.continues(ready))
        ready.proofReady = true
        XCTAssertTrue(MultisigStrk20Actions.continues(ready), "proved, not proposed: propose again")
        XCTAssertFalse(MultisigStrk20Actions.continues(ready, proposed: [.deposit]), "its intent is live")
        ready.submitted = true
        XCTAssertFalse(MultisigStrk20Actions.continues(ready), "already submitted")
        ready.submitted = false
        ready.proofReady = false
        ready.preparedHere = false
        XCTAssertFalse(MultisigStrk20Actions.continues(ready), "only the wallet holding the request proves it")
    }

    /// 2-of-2: Register holds the CallSet signed by this wallet; Share sends it; the co-owner signs and
    /// shares back; Continue then proves, which reaches the prover and is refused offline.
    func testTwoOfTwoRegistrationCollectsTheCoOwnerAndProves() async throws {
        let setup = try await MultisigStrk20Setup.make(threshold: 2)
        let keyWraps = try await shareKey(setup)
        let relay = RecordingRelay()
        let privacy = CountingPrivacy()
        let own = try actions(setup, relays: relay, privacy: privacy)
        var proposed: [String] = []
        own.onProposed = { proposed.append($0) }

        own.register()
        await own.task?.value
        XCTAssertFalse(own.failed, own.result ?? "")
        XCTAssertEqual(own.result, "Waiting for co-owners.")
        let held = try XCTUnwrap(own.cards.first)
        XCTAssertEqual(own.cards.count, 1)
        XCTAssertEqual(held.kind, .register)
        XCTAssertEqual([held.signed, held.threshold], [1, 2], "this wallet signed at once")
        XCTAssertTrue(held.preparedHere)
        XCTAssertEqual(held.offer, .share)
        XCTAssertEqual(privacy.proverPosts, 0, "nothing is proved before the threshold")

        own.share(held)
        await own.task?.value
        XCTAssertFalse(own.failed, own.result ?? "")
        XCTAssertEqual(own.result, "Shared with 1 co-signers.")

        try await sync(setup.coOwner, setup, events: keyWraps + relay.events)
        let backRelay = RecordingRelay()
        let theirs = try actions(setup, core: setup.coOwner, signer: setup.coOwnerSigner, relays: backRelay)
        await theirs.loadCards()
        let received = try XCTUnwrap(theirs.cards.first)
        XCTAssertEqual(received.offer, .sign)
        XCTAssertFalse(received.preparedHere)
        XCTAssertFalse(MultisigStrk20Actions.continues(received))
        theirs.sign(received)
        await theirs.task?.value
        XCTAssertEqual(theirs.result, "You signed.", theirs.result ?? "")
        let signed = try XCTUnwrap(theirs.cards.first)
        XCTAssertEqual(signed.offer, .share)
        theirs.share(signed)
        await theirs.task?.value
        XCTAssertFalse(theirs.failed, theirs.result ?? "")
        XCTAssertEqual(theirs.result, "Shared with 1 co-signers.")

        // The screen opened again: the ready authorization is still listed, so the fragment can be
        // returned again, and it is still not this wallet's to continue.
        let reopened = try actions(setup, core: setup.coOwner, signer: setup.coOwnerSigner, relays: backRelay)
        await reopened.loadCards()
        let kept = try XCTUnwrap(reopened.cards.first)
        XCTAssertEqual([kept.signed, kept.threshold], [2, 2])
        XCTAssertEqual(kept.offer, .share)
        XCTAssertFalse(MultisigStrk20Actions.continues(kept))
        reopened.share(kept)
        await reopened.task?.value
        XCTAssertFalse(reopened.failed, reopened.result ?? "")

        try await sync(setup.core, setup, events: backRelay.events)
        await own.loadCards()
        let ready = try XCTUnwrap(own.cards.first)
        XCTAssertEqual(ready.signed, 2)
        XCTAssertTrue(MultisigStrk20Actions.continues(ready))

        own.resume(ready)
        await own.task?.value
        XCTAssertEqual(privacy.proverPosts, 1, "Continue proves the signed request")
        XCTAssertTrue(own.failed, "the offline proof is not bound to the shared key")
        XCTAssertEqual(own.result, MultisigSetupCopy.strk20PrepareFailed, "never the core's raw reason")
        XCTAssertEqual(proposed, [], "no intent without a proof")
    }

    /// 1-of-2: this wallet's signature meets the threshold, so one tap goes on to prove.
    func testOneOfTwoRegistrationProvesInTheSameTap() async throws {
        let setup = try await MultisigStrk20Setup.make()
        _ = try await shareKey(setup)
        let privacy = CountingPrivacy()
        let own = try actions(setup, privacy: privacy)
        own.register()
        await own.task?.value
        XCTAssertEqual(privacy.proverPosts, 1)
        XCTAssertTrue(own.failed, "the offline proof is not bound to the shared key")
        XCTAssertEqual(own.result, MultisigSetupCopy.strk20PrepareFailed, "never the core's raw reason")

        // The proof is held but its proposal failed: Continue proposes again without a new proof,
        // and Register stays hidden beside the open request.
        let proved = try XCTUnwrap(own.cards.first)
        XCTAssertTrue(proved.proofReady, "the core kept the proof")
        XCTAssertTrue(MultisigStrk20Actions.continues(proved, proposed: own.proposed))
        let all = PrivacyCapabilities(canRegister: true, canShield: true, canSendPrivately: false, canUnshield: false)
        XCTAssertEqual(
            MultisigStrk20Actions.entries(.settled(registration: .unregistered), capabilities: all, cards: own.cards),
            []
        )
        own.resume(proved)
        await own.task?.value
        XCTAssertEqual(privacy.proverPosts, 1, "propose again reuses the held proof")
        XCTAssertEqual(own.result, MultisigSetupCopy.strk20PrepareFailed)
    }

    func testRegisterWithTheOnlyCopyOfTheKeyIsRefused() async throws {
        let setup = try await MultisigStrk20Setup.make()
        let walletCore = setup.core, id = setup.multisigId
        _ = try await walletCore.createMultisigStrk20Key(
            multisigId: id,
            read: ChainReads.multisig(on: mainnet(), via: setup.node) {
                try walletCore.multisigStrk20AuthorityRead(multisigId: id)
            } status: { $0.status() }
        )
        let own = try actions(setup)
        own.register()
        await own.task?.value
        XCTAssertTrue(own.failed)
        XCTAssertEqual(own.cards, [])
    }

    func testDepositOfAnUnbundledTokenIsRefused() async throws {
        let setup = try await MultisigStrk20Setup.make()
        _ = try await shareKey(setup)
        let own = try actions(setup)
        own.deposit(token: "0x5ec0e7", amount: "1")
        await own.task?.value
        XCTAssertTrue(own.failed)
        XCTAssertNotNil(own.result)
        XCTAssertEqual(own.cards, [])
    }

    func testDriverEndsACallSetAtItsTerminalStepAndCancelsOnARefusal() async throws {
        let driver = Strk20ProofDriver(
            endpoint: RpcEndpoint(network: try mainnet(), transport: UnreachableNode()),
            network: .mainnet,
            privacy: CountingPrivacy()
        )
        let proved = StubCallSet([.wait(delayMs: 0), .callSetProved(id: "a:0x1", provingBlock: 7)])
        guard case .callSetProved = try await driver.callSet(proved) else {
            XCTFail("expected the proof")
            return
        }
        XCTAssertFalse(proved.cancelled)
        let refused = StubCallSet([.wait(delayMs: 0)])
        do {
            _ = try await driver.callSet(refused)
            XCTFail("the core refused")
        } catch {
            XCTAssertTrue(refused.cancelled, "a refusal releases the preparation's claim")
        }
    }
}

/// The offline privacy fixture, counting prover requests.
final class CountingPrivacy: PrivacyTransport, RpcTransport, @unchecked Sendable {
    private let fixture = FixturePrivacyTransport(scenario: "unregistered")
    private let lock = NSLock()
    private var provers = 0

    var proverPosts: Int { lock.withLock { provers } }

    func post(_ body: Data, to url: URL) throws -> (status: Int, body: Data) {
        if url.path.hasSuffix("/prover") { lock.withLock { provers += 1 } }
        return try fixture.post(body, to: url)
    }

    func post(_ body: String, to url: URL, write: Bool) throws -> String {
        try fixture.post(body, to: url, write: write)
    }
}

/// A CallSet preparation answering `steps` in turn, then refusing.
private final class StubCallSet: Strk20CallSetPreparationProtocol, @unchecked Sendable {
    private var steps: [Strk20ProofStep]
    private(set) var cancelled = false

    init(_ steps: [Strk20ProofStep]) { self.steps = steps }

    func advance(reply _: PrivacyReply) throws -> Strk20ProofStep {
        guard !steps.isEmpty else { throw Strk20ProofError.Refused }
        return steps.removeFirst()
    }

    func cancel() { cancelled = true }
}
