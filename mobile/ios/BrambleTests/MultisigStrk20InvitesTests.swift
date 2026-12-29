@testable import Bramble
import BrambleCore
import XCTest

/// A co-owner's relay invites (`MultisigStrk20Actions+Invites.swift`). No wallet prepares a typed
/// relay for a multisig yet (neither the extension nor wallet-core v0.19.0), so no real invite can
/// reach a core here: a real core lists none and refuses an unknown one through `FriendlyError`, and
/// the gate and result lines are pinned as rules. Importing, binding and decoding are wallet-core's
/// (`privacy/callsets/typed_relay_parity_tests.rs`, over the extension's recorded invites).
@MainActor
final class MultisigStrk20InvitesTests: XCTestCase {
    func testInvitesFollowCanShieldAlone() {
        let none = PrivacyCapabilities(
            canRegister: false, canShield: false, canSendPrivately: false, canUnshield: false
        )
        var shield = none
        shield.canShield = true
        let others = PrivacyCapabilities(canRegister: true, canShield: false, canSendPrivately: true, canUnshield: true)
        XCTAssertTrue(MultisigStrk20Actions.invitesWrite(shield))
        XCTAssertFalse(MultisigStrk20Actions.invitesWrite(others))
    }

    func testSignedLineCountsTheThreshold() {
        XCTAssertEqual(MultisigStrk20Actions.signedLine(1, threshold: 2), "You signed. Waiting for co-owners.")
        XCTAssertEqual(MultisigStrk20Actions.signedLine(2, threshold: 2), "You signed.")
    }

    func testInviteRefusalsReadTheGenericLine() {
        for reason in [
            "STRK20 relay invite not found", "invalid STRK20 relay invite",
            "STRK20 relay invite conflict", "STRK20 relay invite is too large to share"
        ] {
            let line = MultisigStrk20Actions.describe(CoreError.InvalidInput(reason: reason))
            XCTAssertEqual(line, MultisigSetupCopy.strk20PrepareFailed, reason)
        }
    }

    /// A real core with the key held lists no invites, so the section draws none, and refuses Sign
    /// and Share of an invite it does not store, each reading the generic line.
    func testARealCoreListsNoneAndRefusesAnUnknownInvite() async throws {
        let setup = try await MultisigStrk20Setup.make(threshold: 2)
        _ = try await strk20ShareKey(setup)
        let actions = try strk20Actions(setup)
        await actions.loadCards()
        XCTAssertEqual(actions.invites, [])

        let unknown = Strk20RelayInviteReview(
            id: "\(setup.multisigId):0x1",
            accountId: setup.multisigId,
            title: "Token approval",
            lines: [],
            threshold: 2,
            signed: 0,
            offer: .sign
        )
        actions.sign(unknown)
        await actions.task?.value
        XCTAssertTrue(actions.failed)
        XCTAssertEqual(actions.result, MultisigSetupCopy.strk20PrepareFailed)
        actions.share(unknown)
        await actions.task?.value
        XCTAssertTrue(actions.failed)
        XCTAssertEqual(actions.result, MultisigSetupCopy.strk20PrepareFailed)
        XCTAssertEqual(actions.invites, [], "a reload still lists none")
    }
}
