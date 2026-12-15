@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// Settings › Shadow accounts, twin of Android's `ShadowAccountsTest`: the row's gate, the nonce
/// and other-anonymizer lines, and a scope a real core records when a site's commitment request is
/// approved (over the offline privacy fixture), listed with no further transport.
@MainActor
final class ShadowAccountsTests: XCTestCase {
    private let origin = "https://app.example.com"
    private let pageId = "0f8fad5b-d9cb-469f-a165-70867728950e"
    private static let off = PrivacyCapabilities(
        canRegister: false, canShield: false, canSendPrivately: false, canUnshield: false
    )

    private struct NoNetwork: PortfolioTransport {
        func perform(_: HttpRequest) -> HttpOutcome {
            HttpOutcome(status: 0, retryAfter: nil, body: nil, timedOut: false)
        }
    }

    private func scope(current: Bool, nonces: [String] = []) -> Strk20ShadowScope {
        Strk20ShadowScope(origin: origin, label: "checkout", anonymizer: "0xabc", current: current, nonces: nonces)
    }

    func testTheRowNeedsARecordOrAWrite() {
        XCTAssertFalse(ShadowAccounts.shown(.failed, anyWrite: false))
        XCTAssertFalse(ShadowAccounts.shown(.listed([]), anyWrite: false))
        XCTAssertTrue(ShadowAccounts.shown(.listed([scope(current: true)]), anyWrite: false))
        XCTAssertTrue(ShadowAccounts.shown(.listed([]), anyWrite: true))
        XCTAssertTrue(ShadowAccounts.shown(.failed, anyWrite: true))
    }

    func testNoncesReadInBaseTenAndAnotherAnonymizerIsNamed() {
        XCTAssertEqual(ShadowAccounts.nonces(scope(current: true, nonces: ["0x1", "0xff"])), "#1, #255")
        XCTAssertEqual(
            ShadowAccounts.otherAnonymizer(scope(current: false)),
            "Recorded under another anonymizer, 0xabc. This wallet cannot reach it on the current one."
        )
    }

    func testAnApprovedCommitmentIsListedForItsAccountOnly() async throws {
        let core = try unlockedCore()
        let account = try mainnetAccountId(core)
        try core.selectAccount(accountId: account)
        XCTAssertEqual(ShadowAccounts.read(core, accountId: account), .listed([]))
        XCTAssertEqual(ShadowAccounts.read(core, accountId: nil), .failed)

        let fixture = FixturePrivacyTransport(scenario: "registered")
        let sink = DappRequestSink(core: core, rpc: fixture, http: NoNetwork(), privacy: fixture) { Self.off }
        _ = sink.answer(
            DappRequest(origin: origin, id: pageId, method: "wallet_requestAccounts", params: nil), shown: .mainnet
        )
        _ = sink.approve(try XCTUnwrap(sink.cards.first), accountId: account)
        let commitment = DappRequest(
            origin: origin,
            id: pageId,
            method: "wallet_strk20ShadowAccountCommitment",
            params: #"{"dapp_name":"checkout","nonce":"0x1"}"#
        )
        _ = sink.answer(commitment, shown: .mainnet)
        var delivered: [DappRequestSink.Settled] = []
        sink.strk20.approve(try XCTUnwrap(sink.cards.first)) { delivered += $0 }
        await sink.strk20.idle()
        XCTAssertEqual(delivered.count, 1, "the page hears one answer")

        guard case let .listed(listed) = ShadowAccounts.read(core, accountId: account) else {
            XCTFail("the records read")
            return
        }
        XCTAssertEqual(listed.map(\.origin), [origin])
        XCTAssertEqual(listed.map(\.label), ["checkout"])
        XCTAssertEqual(listed.first?.nonces, ["0x1"])
        XCTAssertEqual(listed.first?.current, true)
        // Another account of the same wallet lists none of it.
        let other = try XCTUnwrap(core.allAccountRecords().first { $0.id != account })
        XCTAssertNotEqual(ShadowAccounts.read(core, accountId: other.id), .listed(listed))
    }
}
