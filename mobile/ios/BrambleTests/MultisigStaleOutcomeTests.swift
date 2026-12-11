@testable import Bramble
import BrambleCore
import XCTest

/// A stale card for a version whose own hash the chain answered for (`settledStaleAction`,
/// `multisig-stale-outcome.test.ts`): a rejected version says it was not sent, a reverted one that
/// it failed on chain, and neither is retried as signed; each offers only "Propose again", or
/// "Continue new proposal" once that proposal exists.
final class MultisigStaleOutcomeTests: XCTestCase {
    private func stale(_ outcome: StaleOutcome) -> MultisigIntent {
        MultisigIntent(
            id: "SN_SEPOLIA:0x1:0x2",
            multisigId: "SN_SEPOLIA:0x1",
            state: .stale,
            staleReason: .fee,
            staleOutcome: outcome,
            summary: "Transfer 1.5 STRK",
            transactionHash: "0x2",
            sender: "0x1",
            nonce: "0x5",
            threshold: 2,
            signerGuids: ["0xa", "0xb"],
            signedPublicKeys: ["0x0", "0x1"],
            maxFee: nil,
            calls: [],
            broadcastTransactionHash: nil,
            package: "{}",
            change: nil,
            nextConfig: nil
        )
    }

    func testASettledStaleVersionOnlyProposesAgain() {
        let leads: [(StaleOutcome, String)] = [
            (.reverted, "Failed on chain, fee paid, nothing transferred."),
            (.rejected, "This version was not sent. Another signer may have sent a different version."),
            (.rejectedNonceUnused, "This version was not sent.")
        ]
        for (outcome, lead) in leads {
            for hasReplacement in [false, true] {
                let (action, note) = MultisigTxText.action(
                    stale(outcome),
                    canSign: true,
                    holdsSigner: true,
                    signers: .match,
                    hasReplacement: hasReplacement
                )
                let (label, tail) = hasReplacement
                    ? ("Continue new proposal", "Continue the new proposal and collect 2 fresh approvals.")
                    : ("Propose again", "Propose again to collect 2 fresh approvals.")
                XCTAssertEqual(action, .updateFee(label: label, retry: false), "\(outcome)")
                XCTAssertEqual(note, "\(lead) \(tail)", "\(outcome)")
            }
            XCTAssertEqual(MultisigTxText.updatedNotice(stale(outcome)), "Ready to review.")
        }
    }
}
