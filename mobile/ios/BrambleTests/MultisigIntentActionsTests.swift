@testable import Bramble
import BrambleCore
import XCTest

/// The intent card's actions (#990) through the real core over the fake node answering from the
/// extension's recorded proposal (`extension-multisig-transactions.json`): a fee-refused intent is
/// re-proposed once and its fee-updated version continued, an intent is deleted, a co-signer's
/// pasted signature counts once verified, and a signer change is decoded on the card. The pasted
/// signatures are the extension's own (its ready package), so they verify against the same hash.
final class MultisigIntentActionsTests: XCTestCase {
    private typealias Wallet = MultisigWallet

    private func wallet() throws -> Wallet { try MultisigWallet.make(bundle: Bundle(for: Self.self)) }

    private func propose(_ wallet: Wallet) async throws -> MultisigTxStep { try await wallet.propose() }

    private func intentRead(_ wallet: Wallet, _ id: String) async throws -> MultisigStateRead {
        try await wallet.intentRead(id)
    }

    /// Proposes the fixture transfer and has both co-signers sign it: ready, at the recorded hash.
    private func ready(_ wallet: Wallet) async throws -> MultisigIntent {
        let step = try await propose(wallet)
        guard case .proposed(let id) = step else { throw MultisigTxError(step) }
        var intent = try XCTUnwrap(try wallet.stored().first { $0.id == id })
        for index in try XCTUnwrap(wallet.proposal["cosignerAccountIndexes"] as? [Int]) {
            let read = try await intentRead(wallet, id)
            let signer = try wallet.signer(index)
            intent = try wallet.core.signMultisigIntent(intentId: id, signerAccountId: signer, state: read)
        }
        return intent
    }

    /// Pastes `fragment` into the intent `id` against a fresh read, as the card does.
    private func paste(
        _ fragment: SignatureFragment,
        into id: String,
        _ wallet: Wallet
    ) async throws -> MultisigIntent {
        let read = try await intentRead(wallet, id)
        return try wallet.core.importMultisigSignature(
            intentId: id,
            publicKey: fragment.publicKey,
            r: fragment.sigR,
            s: fragment.sigS,
            state: read
        )
    }

    private func repropose(_ wallet: Wallet, _ staleId: String) async throws -> MultisigTxStep {
        let read = try await ChainReads.authority(of: wallet.address, on: wallet.network, via: wallet.node)
        let plan = try wallet.core.proposeMultisigTransaction(
            read: read,
            request: .repropose(intentId: staleId),
            tokens: TokenPreferences(persisted: nil),
            confirmResend: false
        )
        return try await MultisigTxDriver.run(plan, network: wallet.network, transport: wallet.node)
    }

    func testAFeeRefusedIntentIsUpdatedOnceAndThenContinued() async throws {
        let wallet = try wallet()
        let intent = try await ready(wallet)
        wallet.node.refuseFee = true
        let read = try await intentRead(wallet, intent.id)
        let submission = try wallet.core.submitMultisigIntent(intentId: intent.id, state: read)
        let refused = try await MultisigTxDriver.run(submission, network: wallet.network, transport: wallet.node)
        XCTAssertEqual(refused, .failed(failure: .feeExpired))
        let stale = try XCTUnwrap(try wallet.stored().first { $0.id == intent.id })
        XCTAssertEqual(stale.state, .stale)
        XCTAssertEqual(stale.staleReason, .fee)
        XCTAssertNil(try wallet.core.multisigFeeReplacement(intentId: stale.id))
        let (action, note) = MultisigTxText.action(stale, canSign: false, holdsSigner: true, signers: .match)
        XCTAssertEqual(action, .updateFee(label: MultisigCopy.actionUpdateFee, retry: true))
        XCTAssertEqual(
            note,
            "The network refused this version: the fee rose above what was signed. Update the network fee and "
                + "collect 2 fresh approvals. You can retry this version with its existing 2 approvals if "
                + "network fees fall."
        )

        wallet.node.refuseFee = false
        wallet.node.gasBump = 0x1000
        guard case .proposed(let updatedId) = try await repropose(wallet, stale.id) else {
            XCTFail("the stale intent's calls are proposed again")
            return
        }
        XCTAssertNotEqual(updatedId, stale.id)
        let stored = try wallet.stored()
        let updated = try XCTUnwrap(stored.first { $0.id == updatedId })
        XCTAssertEqual(updated.calls, stale.calls, "the stored calls, never the host's")
        XCTAssertEqual(updated.nonce, stale.nonce)
        XCTAssertEqual(updated.state, .collecting)
        XCTAssertEqual(try wallet.core.multisigFeeReplacement(intentId: stale.id)?.id, updatedId)
        XCTAssertEqual(MultisigTxText.kicker(updated, among: stored), MultisigCopy.cardFeeUpdated)

        // The stale card now continues the stored version rather than proposing twice.
        let (continued, continuedNote) = MultisigTxText.action(
            stale, canSign: false, holdsSigner: true, signers: .match, hasReplacement: true
        )
        XCTAssertEqual(continued, .updateFee(label: MultisigCopy.actionContinueFeeUpdated, retry: true))
        XCTAssertEqual(continuedNote?.hasPrefix(MultisigCopy.staleFeeRefused + " Continue the fee-updated"), true)
        let (_, replacedNote) = MultisigTxText.action(
            updated, canSign: true, holdsSigner: true, signers: .match, isReplacement: true
        )
        XCTAssertEqual(
            replacedNote,
            "The network fee was updated, which created a different transaction hash. Approvals from the previous "
                + "attempt cannot authorize this version. 0 of 2 fresh approvals collected."
        )
        XCTAssertEqual(wallet.node.writes, 1, "only the refused submission was posted")
    }

    /// The wallet gateway refuses the submission before forwarding it (audit A3): the core ends
    /// `gatewayRefused`, the screen shows its sentence, nothing is filed and the intent stays ready.
    func testAGatewayRefusedSubmissionStaysReadyToSendAgain() async throws {
        let wallet = try wallet()
        XCTAssertEqual(URL(string: wallet.network.rpcUrls.first ?? "")?.host, "wallet.nodes.starknet.org")
        let intent = try await ready(wallet)
        wallet.node.gatewayRefusal = "screening_denied"
        let submission = try wallet.core.submitMultisigIntent(
            intentId: intent.id,
            state: try await intentRead(wallet, intent.id)
        )
        let refused = try await MultisigTxDriver.run(submission, network: wallet.network, transport: wallet.node)
        XCTAssertEqual(refused, .gatewayRefused(code: "screening_denied"))
        XCTAssertEqual(MultisigTxError(refused).errorDescription, gatewayRefusalMessage(code: "screening_denied"))
        XCTAssertEqual(try wallet.stored().first { $0.id == intent.id }?.state, .ready)
        XCTAssertEqual(wallet.node.writes, 1, "the refused submission was posted once")

        wallet.node.gatewayRefusal = nil
        let again = try wallet.core.submitMultisigIntent(
            intentId: intent.id,
            state: try await intentRead(wallet, intent.id)
        )
        let sent = try await MultisigTxDriver.run(again, network: wallet.network, transport: wallet.node)
        XCTAssertEqual(sent, .submitted(hash: try fixtureValue(wallet.proposal, "transactionHash")))
    }

    func testOnlyAStaleIntentIsProposedAgain() async throws {
        let wallet = try wallet()
        guard case .proposed(let id) = try await propose(wallet) else {
            XCTFail("proposed")
            return
        }
        XCTAssertThrowsError(try wallet.core.multisigFeeReplacement(intentId: "missing"))
        do {
            _ = try await repropose(wallet, id)
            XCTFail("a collecting intent is not proposed again")
        } catch {
            // The core's reason; `describeRefusal` shows it as written (no friendly sentence names it).
            XCTAssertEqual("\(error)", #"InvalidInput(reason: "That transaction is unavailable")"#)
        }
    }

    func testADeletedIntentIsGone() async throws {
        let wallet = try wallet()
        guard case .proposed(let id) = try await propose(wallet) else {
            XCTFail("proposed")
            return
        }
        try wallet.core.removeMultisigIntent(intentId: id)
        XCTAssertTrue(try wallet.stored().isEmpty)
        XCTAssertThrowsError(try wallet.core.removeMultisigIntent(intentId: id))
        XCTAssertEqual(MultisigCopy.intentsDelete, "Delete saved transaction")
        XCTAssertEqual(MultisigCopy.intentsConfirmDelete, "Confirm delete")
    }

    func testAPastedSignatureCountsOnceVerified() async throws {
        let wallet = try wallet()
        guard case .proposed(let id) = try await propose(wallet) else {
            XCTFail("proposed")
            return
        }
        let readyPackage: String = try fixtureValue(wallet.proposal, "readyPackage")
        let package = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(readyPackage.utf8)) as? [String: Any])
        let packaged: [String: Any] = try fixtureValue(package, "intent")
        let signatures: [[String: String]] = try fixtureValue(packaged, "signatures")
        let texts = try signatures.map { signature in
            String(decoding: try JSONSerialization.data(withJSONObject: signature), as: UTF8.self)
        }

        XCTAssertNil(SignatureFragment("not json"))
        XCTAssertNil(SignatureFragment(#"{"publicKey":"0x1","r":"0x2"}"#), "every field")
        XCTAssertNil(SignatureFragment(#"{"publicKey":"0x1","r":"0x2","s":"0x3","x":"0x4"}"#), "nothing else")
        XCTAssertNil(SignatureFragment(#"{"publicKey":"0x1","r":2,"s":"0x3"}"#), "strings only")
        XCTAssertNil(SignatureFragment(#"{"publicKey":"0x1","r":"0x2","s":"0x3"}x"#), "one object")

        let first = try XCTUnwrap(SignatureFragment(texts[0]))
        let tampered = try XCTUnwrap(SignatureFragment(texts[0].replacingOccurrences(of: first.sigR, with: first.sigS)))
        let refusedTampered = (try? await paste(tampered, into: id, wallet)) == nil
        XCTAssertTrue(refusedTampered, "a signature over another hash never counts")

        var intent = try await paste(first, into: id, wallet)
        XCTAssertEqual(intent.signedPublicKeys.count, 1)
        let refusedTwice = (try? await paste(first, into: id, wallet)) == nil
        XCTAssertTrue(refusedTwice, "the same signer counts once")

        intent = try await paste(try XCTUnwrap(SignatureFragment(texts[1])), into: id, wallet)
        XCTAssertEqual(intent.state, .ready)
        XCTAssertEqual(intent.package, readyPackage, "the extension's ready package, byte for byte")
        XCTAssertEqual(wallet.node.writes, 0)
    }

    func testASignerChangeIsDecodedOnTheCard() async throws {
        let wallet = try wallet()
        let signers: [[String: Any]] = try fixtureValue(wallet.net, "signers")
        let added = try XCTUnwrap(signers.first { $0["accountIndex"] as? Int == 3 }?["publicKey"] as? String)
        let read = try await ChainReads.authority(of: wallet.address, on: wallet.network, via: wallet.node)
        let plan = try wallet.core.proposeMultisigTransaction(
            read: read,
            request: .changeSigners(change: .addSigners(signerPublicKeys: [added], threshold: 2)),
            tokens: TokenPreferences(persisted: nil),
            confirmResend: false
        )
        let step = try await MultisigTxDriver.run(plan, network: wallet.network, transport: wallet.node)
        guard case .proposed(let id) = step else {
            XCTFail("proposed")
            return
        }
        let intent = try XCTUnwrap(try wallet.stored().first { $0.id == id })
        let change = try XCTUnwrap(intent.change)
        let next = try XCTUnwrap(intent.nextConfig)
        XCTAssertEqual(next.signerPublicKeys.count, 4)
        XCTAssertTrue(next.signerPublicKeys.contains(added))
        XCTAssertEqual(
            MultisigTxText.changeThreshold(intent, current: 3, next: next),
            "Threshold · 2 of 3 before → 2 of 4 after"
        )
        XCTAssertEqual(MultisigTxText.resultingThreshold(next), "Resulting threshold · 2 of 4")
        let lines = MultisigTxText.changeLines(change)
        XCTAssertEqual(lines.map(\.key), [added])
        XCTAssertEqual(lines.first?.text, "Add \(added.prefix(10))…\(added.suffix(6))")
        XCTAssertEqual(lines.first?.copyLabel, MultisigCopy.changeCopyAdd)
        XCTAssertEqual(MultisigTxText.changeLines(.changeThreshold(threshold: 1)), [])
        XCTAssertEqual(
            MultisigTxText.changeLines(.replaceSigner(addSignerPublicKey: "0x1", removeSignerPublicKey: "0x2"))
                .map(\.text),
            ["Remove 0x2", "Add 0x1"]
        )
        let account: [String: Any] = try fixtureValue(wallet.net, "account")
        XCTAssertEqual(snapshotClassHash(intent), account["classHash"] as? String)

        // A transfer decodes no change.
        guard case .proposed(let transferId) = try await propose(wallet) else {
            XCTFail("proposed")
            return
        }
        XCTAssertNil(try wallet.stored().first { $0.id == transferId }?.change)
    }
}
