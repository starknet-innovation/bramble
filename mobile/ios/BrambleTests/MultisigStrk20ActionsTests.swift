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

    func testACardsControlFollowsItsKindsCapability() throws {
        func writes(_ kind: Strk20CallSetKind, _ capabilities: PrivacyCapabilities, fee: Bool = true) throws -> Bool {
            var card = try review(kind: kind)
            if fee {
                card.feeTokenAddress = card.tokenAddress
                card.feeAmount = "6000000000000000000"
                card.feeRecipient = "0x789"
            }
            return MultisigStrk20Actions.writes(card, capabilities: capabilities, tokens: mainnetTracked())
        }
        let registerOnly = PrivacyCapabilities(
            canRegister: true, canShield: false, canSendPrivately: true, canUnshield: true
        )
        XCTAssertTrue(try writes(.register, registerOnly))
        XCTAssertFalse(try writes(.deposit, registerOnly))
        let shieldOnly = PrivacyCapabilities(
            canRegister: false, canShield: true, canSendPrivately: false, canUnshield: false
        )
        XCTAssertTrue(try writes(.deposit, shieldOnly))
        XCTAssertFalse(try writes(.register, shieldOnly))
        // A relayed send or unshield follows its own capability, and only with the fee shown.
        XCTAssertTrue(try writes(.transfer, registerOnly))
        XCTAssertTrue(try writes(.withdraw, registerOnly))
        XCTAssertFalse(try writes(.transfer, shieldOnly))
        XCTAssertFalse(try writes(.withdraw, shieldOnly))
        XCTAssertFalse(try writes(.transfer, registerOnly, fee: false), "the digest signs a fee the card must show")
        XCTAssertFalse(try writes(.withdraw, registerOnly, fee: false))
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

    func testLiveIntentsAreTheLiveIds() {
        XCTAssertEqual(MultisigStrk20Actions.liveIntents([]), [])
    }

    func testDiscardIsOfferedUntilSubmittedOrProposedLive() throws {
        var card = try review(kind: .deposit)
        XCTAssertTrue(MultisigStrk20Actions.discards(card))
        card.proposedIntentId = "i1"
        XCTAssertFalse(MultisigStrk20Actions.discards(card, live: ["i1"]), "its intent is live")
        XCTAssertTrue(MultisigStrk20Actions.discards(card, live: ["i2"]), "its intent went stale")
        card.proposedIntentId = nil
        card.submitted = true
        XCTAssertFalse(MultisigStrk20Actions.discards(card), "the relay accepted it")
    }

    func testChangeLinesKeepEachNoteBeforeTheFee() throws {
        let network = try mainnet(), tracked = mainnetTracked()
        let strk = try XCTUnwrap(network.tokens.first { $0.symbol == "STRK" })
        var card = try review(kind: .transfer)
        card.recipient = "0xb0b"
        card.change = [Strk20CallSetChange(tokenAddress: strk.address, amount: "53000000000000000000")]
        XCTAssertEqual(MultisigStrk20CardText.change(card, tokens: tracked), ["Keep 53 STRK in this multisig"])
        XCTAssertEqual(
            MultisigStrk20CardText.lines(card, network: network, tokens: tracked, address: "0x123").last,
            "Keep 53 STRK in this multisig"
        )
        card.change.append(Strk20CallSetChange(tokenAddress: "0x777", amount: "1"))
        XCTAssertEqual(MultisigStrk20CardText.change(card, tokens: tracked).last, .some(nil), "an untracked token")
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
            refresh: false,
            proposedIntentId: nil,
            change: []
        )
    }

    func testCardLinesAreTheExtensionsReview() throws {
        let network = try mainnet(), tokens = mainnetTracked()
        let card = try review(kind: .deposit)
        XCTAssertEqual(MultisigStrk20CardText.lines(card, network: network, tokens: tokens, address: "0x123"), [
            "Account 0x" + String(repeating: "0", count: 61) + "123",
            "Network \(network.name)",
            "Deposit 1.5 STRK"
        ])
        var moved = card
        moved.kind = .transfer
        moved.recipient = "0x123"
        XCTAssertEqual(
            MultisigStrk20CardText.lines(moved, network: network, tokens: tokens, address: "0x123").last,
            "Keep 1.5 STRK in this multisig"
        )
        moved.kind = .withdraw
        moved.recipient = "0xb0b"
        XCTAssertEqual(
            MultisigStrk20CardText.lines(moved, network: network, tokens: tokens, address: "0x123").last,
            "Withdraw 1.5 STRK to 0x" + String(repeating: "0", count: 61) + "b0b"
        )
        var register = card
        register.kind = .register
        XCTAssertEqual(
            MultisigStrk20CardText.lines(register, network: network, tokens: tokens, address: "0x123").last,
            "Register this multisig's private balance"
        )
        XCTAssertFalse(MultisigStrk20Actions.continues(card), "one signature short of two")
        var ready = card
        ready.signed = 2
        XCTAssertTrue(MultisigStrk20Actions.continues(ready))
        ready.proofReady = true
        XCTAssertTrue(MultisigStrk20Actions.continues(ready), "proved, not proposed: propose again")
        ready.proposedIntentId = "i1"
        XCTAssertFalse(MultisigStrk20Actions.continues(ready, live: ["i1"]), "its intent is live")
        XCTAssertTrue(MultisigStrk20Actions.continues(ready, live: ["i2"]), "its intent went stale: propose again")
        ready.proposedIntentId = nil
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
        let keyWraps = try await strk20ShareKey(setup)
        let relay = RecordingRelay()
        let privacy = CountingPrivacy()
        let own = try strk20Actions(setup, relays: relay, privacy: privacy)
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

        try await strk20Sync(setup.coOwner, setup, events: keyWraps + relay.events)
        let backRelay = RecordingRelay()
        let theirs = try strk20Actions(setup, core: setup.coOwner, signer: setup.coOwnerSigner, relays: backRelay)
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
        let reopened = try strk20Actions(setup, core: setup.coOwner, signer: setup.coOwnerSigner, relays: backRelay)
        await reopened.loadCards()
        let kept = try XCTUnwrap(reopened.cards.first)
        XCTAssertEqual([kept.signed, kept.threshold], [2, 2])
        XCTAssertEqual(kept.offer, .share)
        XCTAssertFalse(MultisigStrk20Actions.continues(kept))
        reopened.share(kept)
        await reopened.task?.value
        XCTAssertFalse(reopened.failed, reopened.result ?? "")

        try await strk20Sync(setup.core, setup, events: backRelay.events)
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
        _ = try await strk20ShareKey(setup)
        let privacy = CountingPrivacy()
        let own = try strk20Actions(setup, privacy: privacy)
        own.register()
        await own.task?.value
        XCTAssertEqual(privacy.proverPosts, 1)
        XCTAssertTrue(own.failed, "the offline proof is not bound to the shared key")
        XCTAssertEqual(own.result, MultisigSetupCopy.strk20PrepareFailed, "never the core's raw reason")

        // The proof is held but its proposal failed: Continue proposes again without a new proof,
        // and Register stays hidden beside the open request.
        let proved = try XCTUnwrap(own.cards.first)
        XCTAssertTrue(proved.proofReady, "the core kept the proof")
        XCTAssertTrue(MultisigStrk20Actions.continues(proved, live: own.live))
        let all = PrivacyCapabilities(canRegister: true, canShield: true, canSendPrivately: false, canUnshield: false)
        XCTAssertEqual(
            MultisigStrk20Actions.entries(.settled(registration: .unregistered), capabilities: all, cards: own.cards),
            []
        )
        own.resume(proved)
        await own.task?.value
        XCTAssertEqual(privacy.proverPosts, 1, "propose again reuses the held proof")
        XCTAssertEqual(own.result, MultisigSetupCopy.strk20PrepareFailed)

        // Discard forgets it here, and Register is offered again.
        XCTAssertTrue(MultisigStrk20Actions.discards(proved, live: own.live))
        own.discard(proved)
        await own.task?.value
        XCTAssertEqual(own.result, MultisigSetupCopy.strk20Discarded)
        XCTAssertEqual(own.cards.map(\.id), [])
        XCTAssertEqual(
            MultisigStrk20Actions.entries(.settled(registration: .unregistered), capabilities: all, cards: own.cards),
            [.register]
        )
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
        let own = try strk20Actions(setup)
        own.register()
        await own.task?.value
        XCTAssertTrue(own.failed)
        XCTAssertEqual(own.cards, [])
    }

    /// The extension's review scope is the tracked tokens: a custom one the form offers is one its
    /// card names, and an untracked one leaves the card without its action line.
    func testACustomTrackedTokenIsOfferedAndNamedOnItsCard() async throws {
        let preferences = TokenPreferences(persisted: nil)
        _ = try preferences.add(token: TokenConfig(
            id: "", network: .mainnet, address: "0x5ec0e7", symbol: "CSTM", name: "Custom", decimals: 6
        ))
        let setup = try await MultisigStrk20Setup.make()
        let own = try strk20Actions(setup) { preferences }
        let custom = try XCTUnwrap(
            own.tokens.first { MultisigStrk20CardText.same($0.address, "0x5ec0e7") }, "the deposit form offers it"
        )
        var card = try review(kind: .deposit)
        card.tokenAddress = custom.address
        card.amount = "1500000"
        let lines = MultisigStrk20CardText.lines(card, network: try mainnet(), tokens: own.tokens, address: "0x123")
        XCTAssertEqual(lines.last, "Deposit 1.5 CSTM")
        XCTAssertNil(MultisigStrk20CardText.action(card, tokens: mainnetTracked(), address: "0x123"))
    }

    func testDepositOfAnUnbundledTokenIsRefused() async throws {
        let setup = try await MultisigStrk20Setup.make()
        _ = try await strk20ShareKey(setup)
        let own = try strk20Actions(setup)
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

/// `setup`'s private actions on `core` (this wallet's by default), signing as `signer`, over the
/// stub relay and the offline privacy fixture as service and pool node.
@MainActor
func strk20Actions(
    _ setup: MultisigStrk20Setup,
    core: WalletCore? = nil,
    signer: String? = nil,
    relays: RelayTransport = StubRelayTransport(events: []),
    privacy: PrivacyTransport & RpcTransport = CountingPrivacy(),
    preferences: @escaping () -> TokenPreferences = { TokenPreferences(persisted: nil) }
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
        preferences: { preferences() },
        publishing: { _ in
            // Untracked: no store to lock.
        }
    )
}

/// Creates the key on this wallet and shares it with the co-owner; returns the wraps published.
@MainActor
func strk20ShareKey(
    _ setup: MultisigStrk20Setup,
    service: PrivacyTransport & RpcTransport = FixturePrivacyTransport(scenario: "unregistered")
) async throws -> [String] {
    let relay = RecordingRelay()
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
@MainActor
func strk20Sync(_ core: WalletCore, _ setup: MultisigStrk20Setup, events: [String]) async throws {
    let now = UInt64(Date().timeIntervalSince1970)
    let plan = try core.coordinationSyncBegin(multisigId: setup.multisigId, now: now)
    StubRelayTransport(events: events).sync(plan, policy: try core.relayPolicy())
    var step = try core.coordinationSyncOpen(plan: plan, tokens: TokenPreferences(persisted: nil))
    while case let .read(read) = step {
        _ = try await ChainReads.multisig(on: mainnet(), via: setup.node) { read } status: { $0.status() }
        step = try core.coordinationSyncImport(plan: plan, read: read)
    }
}
