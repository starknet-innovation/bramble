@testable import Bramble
import BrambleCore
import XCTest

/// The read-only flag and its confirmation against the extension's `readOnlyNotice` and
/// `recoveryConfirmCopy` (`recovery-view.ts`): each branch in its order, the step the action
/// starts, the confirmation per step, and the UTC instant and fee formats.
final class RecoveryNoticeTests: XCTestCase {
    private let readyAt: UInt64 = 1_760_086_400 // 10/10/25 at 08h53 UTC
    private let expiresAt: UInt64 = 1_760_172_800 // 11/10/25 at 08h53 UTC

    private func verdict(
        _ reason: ReadOnlyReason,
        stage: RecoveryStage? = nil,
        pendingUntil: UInt64? = nil,
        expiresAt: UInt64? = nil,
        recovery: Bool = true
    ) -> Signability {
        Signability(
            readOnly: true,
            reason: reason,
            recovery: recovery
                ? RecoveryState(delaySeconds: 86_400, expiresAt: expiresAt, pendingUntil: pendingUntil, stage: stage)
                : nil
        )
    }

    private func review(
        _ step: RecoveryStep,
        expiresAt: UInt64? = nil,
        replaces: ReplacedEscape? = nil
    ) -> RecoveryReview {
        RecoveryReview(
            step: step,
            readyAt: readyAt,
            expiresAt: expiresAt,
            replaces: replaces,
            replacesReadyAt: nil,
            maxFee: "12080340001866240"
        )
    }

    private func content(_ verdict: Signability?, ledger: Bool = false) -> RecoveryNotice.Content? {
        RecoveryNotice.content(verdict: verdict, ledger: ledger)
    }

    func testAnAccountThatSignsOrIsUnknownHasNoFlag() {
        XCTAssertNil(content(nil))
        XCTAssertNil(content(Signability(readOnly: false, reason: nil, recovery: nil)))
        XCTAssertNil(RecoveryNotice.step(verdict: nil, ledger: false))
    }

    func testAnUndeployedBraavosAccountIsNotDeployed() {
        let flag = content(verdict(.undeployed, recovery: false))
        XCTAssertEqual(flag?.title, "Not deployed")
        XCTAssertEqual(flag?.icon, .rocket)
        XCTAssertEqual(flag?.detail, "Deploy this account first (Settings → Deploy account).")
        XCTAssertNil(flag?.action)
    }

    func testALedgerAccountIsToldRecoveryIsUnavailable() {
        let guardian = content(verdict(.guardian), ledger: true)
        XCTAssertEqual(guardian?.title, "Read only")
        XCTAssertEqual(guardian?.detail, "Removing the guardian isn't available for Ledger accounts.")
        XCTAssertNil(guardian?.action)
        XCTAssertEqual(
            content(verdict(.strongSigner), ledger: true)?.detail,
            "Removing 2FA isn't available for Ledger accounts."
        )
        let ready = verdict(.guardian, stage: .ready, expiresAt: expiresAt)
        XCTAssertNil(RecoveryNotice.step(verdict: ready, ledger: true))
        XCTAssertNil(RecoveryNotice.step(verdict: verdict(.strongSigner, recovery: false), ledger: true))
    }

    func testABackupGuardianOrAnUnreadableOneOffersNothing() {
        XCTAssertEqual(
            content(verdict(.guardian, stage: .backupGuardian))?.detail,
            "This account has a backup guardian, so the recovery phrase can't remove its guardian."
        )
        XCTAssertEqual(
            content(verdict(.guardian, stage: .backupUnknown))?.detail,
            "Couldn't check this account's backup guardian, so recovery isn't offered. Try again later."
        )
        XCTAssertNil(content(verdict(.guardian, stage: .backupGuardian))?.action)
        XCTAssertNil(RecoveryNotice.step(verdict: verdict(.guardian, stage: .backupUnknown), ledger: false))
    }

    func testAReadyRemovalCompletes() {
        let ready = verdict(.guardian, stage: .ready, expiresAt: expiresAt)
        XCTAssertEqual(content(ready)?.detail, "Guardian removal is ready. Complete it before 11/10/25 at 08h53 UTC.")
        XCTAssertEqual(content(ready)?.action, "Complete recovery")
        XCTAssertEqual(RecoveryNotice.step(verdict: ready, ledger: false), .guardianComplete)
    }

    func testAnExpiredOrReplacingStageStartsAgain() {
        let expired = verdict(.guardian, stage: .expired, expiresAt: expiresAt)
        XCTAssertEqual(
            content(expired)?.detail,
            "The last guardian removal expired on 11/10/25 at 08h53 UTC without being completed."
        )
        XCTAssertEqual(content(expired)?.action, "Recover account")
        XCTAssertEqual(RecoveryNotice.step(verdict: expired, ledger: false), .guardianStart)
        let owner = verdict(.guardian, stage: .ownerEscape)
        XCTAssertEqual(content(owner)?.detail, "Your guardian has started replacing this account's key.")
        XCTAssertEqual(RecoveryNotice.step(verdict: owner, ledger: false), .guardianStart)
        let change = verdict(.guardian, stage: .guardianChange)
        XCTAssertEqual(
            content(change)?.detail,
            "A change to a new guardian, started with this account's key, is pending."
        )
        XCTAssertEqual(content(change)?.action, "Recover account")
    }

    func testARunningRemovalShowsItsWindowWithoutAnAction() {
        let pending = verdict(.guardian, stage: .pending, pendingUntil: readyAt, expiresAt: expiresAt)
        XCTAssertEqual(
            content(pending)?.detail,
            "Removing the guardian — you can complete it after 10/10/25 at 08h53 UTC, until 11/10/25 at 08h53 UTC. "
                + "Cancelling needs this account's key and your guardian together, in Ready."
        )
        XCTAssertNil(content(pending)?.action)
        let braavos = verdict(.strongSigner, pendingUntil: readyAt)
        XCTAssertEqual(
            content(braavos)?.detail,
            "Removing 2FA — usable on 10/10/25 at 08h53 UTC. Your Braavos device can still stop this."
        )
        XCTAssertNil(RecoveryNotice.step(verdict: braavos, ledger: false))
    }

    func testARecoverableAccountWithNothingRunningOffersRecovery() {
        let guardian = verdict(.guardian, recovery: false)
        XCTAssertEqual(content(guardian)?.action, "Recover account")
        XCTAssertNil(content(guardian)?.detail)
        XCTAssertEqual(RecoveryNotice.step(verdict: guardian, ledger: false), .guardianStart)
        let twoFactor = verdict(.strongSigner)
        XCTAssertEqual(content(twoFactor)?.action, "Recover account")
        XCTAssertEqual(RecoveryNotice.step(verdict: twoFactor, ledger: false), .twoFactor)
    }

    func testAnUnrecoverableReasonIsReadOnlyAlone() {
        for reason in [ReadOnlyReason.braavos, .ownerChanged, .ownerType, .release] {
            let flag = content(verdict(reason, recovery: false))
            XCTAssertEqual(flag?.title, "Read only")
            XCTAssertNil(flag?.detail)
            XCTAssertNil(flag?.action)
            XCTAssertNil(RecoveryNotice.step(verdict: verdict(reason, recovery: false), ledger: false))
        }
    }

    func testTheConfirmationStatesEachStep() {
        let replacing = review(.guardianStart, expiresAt: expiresAt, replaces: .ownerEscape)
        let start = RecoveryConfirmCopy.make(review: replacing)
        XCTAssertEqual(start.title, "Remove the guardian from this account?")
        XCTAssertEqual(
            start.warning,
            "Your guardian has started replacing this account's key. "
                + "Continuing cancels that change. If you asked for it, don't continue."
        )
        XCTAssertEqual(start.lines, [
            "This starts removing the guardian. Once it is removed, your recovery phrase alone controls the account.",
            "You can complete the removal after 10/10/25 at 08h53 UTC, until 11/10/25 at 08h53 UTC. "
                + "After that, it expires.",
            "Cancelling needs this account's key and your guardian together, in Ready.",
            "Maximum network fee: 0.01208 STRK"
        ])
        XCTAssertEqual(start.confirm, "Start removal")
        let noWindow = RecoveryConfirmCopy.make(review: review(.guardianStart, replaces: .guardianChange))
        XCTAssertEqual(noWindow.lines[1], "You can complete the removal after 10/10/25 at 08h53 UTC.")
        XCTAssertEqual(noWindow.warning?.hasPrefix("A change to a new guardian"), true)
        let complete = RecoveryConfirmCopy.make(review: review(.guardianComplete, expiresAt: expiresAt))
        XCTAssertEqual(complete.title, "Complete guardian removal?")
        XCTAssertNil(complete.warning)
        XCTAssertEqual(complete.lines.count, 2)
        XCTAssertEqual(complete.confirm, "Remove guardian")
        let braavos = RecoveryConfirmCopy.make(review: review(.twoFactor))
        XCTAssertEqual(braavos.title, "Remove 2FA from this account?")
        XCTAssertEqual(
            braavos.lines[1],
            "Takes effect after 10/10/25 at 08h53 UTC. Until then, you can cancel it from your Braavos device."
        )
        XCTAssertEqual(braavos.confirm, "Remove 2FA")
    }

    func testInstantsAreUtcWithMinutesFloored() {
        XCTAssertEqual(RecoveryInstant.format(1_760_000_059), "09/10/25 at 08h54 UTC")
        XCTAssertEqual(RecoveryInstant.format(0), "01/01/70 at 00h00 UTC")
    }

    func testTheFeeIsTruncatedLikeFormatFri() {
        XCTAssertEqual(RecoveryConfirmCopy.strk(fri: "12080340001866240"), "0.01208 STRK")
        XCTAssertEqual(RecoveryConfirmCopy.strk(fri: "1999999999999999999"), "1.999999 STRK")
        XCTAssertEqual(RecoveryConfirmCopy.strk(fri: "1000000000000000000"), "1 STRK")
        XCTAssertEqual(RecoveryConfirmCopy.strk(fri: "0"), "0 STRK")
    }

    func testTheSuccessToastNamesTheStep() {
        XCTAssertEqual(RecoveryFlowModel.submitted(review(.twoFactor)), "2FA removal started.")
        XCTAssertEqual(RecoveryFlowModel.submitted(review(.guardianComplete)), "Guardian removed.")
        XCTAssertEqual(RecoveryFlowModel.submitted(review(.guardianStart)), "Guardian removal started.")
    }

    func testAnOutOfRangeInstantStillFormats() {
        for seconds in [UInt64.max, 100_000_000_000_000_000] {
            XCTAssertTrue(RecoveryInstant.format(seconds).hasSuffix(" UTC"))
        }
    }

    func testAReviewFailureIsWordedAsTheExtensionDoes() {
        let node = SendFailure(code: .nodeError, hash: nil, detail: "Transaction execution error")
        XCTAssertEqual(RecoveryFlowModel.reviewFailure(node), SendFailureText.message(node))
        let refused = SendFailure(code: .recoveryRefused, hash: nil, detail: "unknown-reason")
        XCTAssertEqual(RecoveryFlowModel.reviewFailure(refused), RecoveryCopy.reviewFailed)
    }
}
