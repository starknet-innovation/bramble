@testable import Bramble
import BrambleCore
import XCTest

/// "Unlock private transactions" and the settle re-read schedule (docs/privacy.md §11).
final class PrivacyUnlockTests: XCTestCase {
    func testTheSettleScheduleIsTheExtensionsBurstThenTickAfterEachRead() {
        let start = ContinuousClock.now
        XCTAssertEqual(PrivacySettle.due(0, start: start, now: start), start + .milliseconds(500))
        XCTAssertEqual(PrivacySettle.due(1, start: start, now: start + .seconds(1)), start + .milliseconds(1_500))
        // After the burst the next read waits 3 s from the end of the last one, however long it took.
        let slowReadEnded = start + .seconds(20)
        XCTAssertEqual(PrivacySettle.due(2, start: start, now: slowReadEnded), slowReadEnded + .seconds(3))
        XCTAssertNotNil(PrivacySettle.due(9, start: start, now: start + .seconds(116)))
        XCTAssertNil(PrivacySettle.due(9, start: start, now: start + .seconds(117)), "two minutes from the write")
    }

    func testAFreshAccountHasNothingToUnlock() throws {
        let core = try unlockedCore()
        XCTAssertFalse(try core.unlockStrk20PendingWrite(accountId: mainnetAccountId(core)))
    }

    func testAnUnknownAccountIsRefused() throws {
        let core = try unlockedCore()
        XCTAssertThrowsError(try core.unlockStrk20PendingWrite(accountId: "missing"))
    }
}
