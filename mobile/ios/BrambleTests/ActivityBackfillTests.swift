@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// The slow pass's receipt-fee backfill (audit A13) through the store's observation pass.
@MainActor
final class ActivityBackfillTests: XCTestCase {
    /// A reverted send with no fee is no longer observed, but the core names it for backfill, so
    /// the pass still reads it through `refreshActivity` (whose first read is its status).
    func testASettledRowMissingItsFeeIsRefreshedOnTheSlowPass() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let core = try unlockedCore(in: dir)
        let node = MockNode()
        let store = WalletStore(core: core, rpc: RpcClient(transport: node))
        // MockNode answers as Sepolia; the store restores the last saved network, which a fresh
        // simulator leaves at Mainnet.
        let previous = store.network
        store.network = .sepolia
        defer { store.network = previous }
        let account = try ozRecord(core, store.network)
        let now = UInt64((Date().timeIntervalSince1970 * 1_000).rounded(.down))
        let hash = "0xb001"
        let row: [String: Any] = [
            "accountId": account.id, "hash": hash, "kind": "transfer",
            "networkId": String(account.id.prefix { $0 != ":" }), "origin": "wallet",
            "status": "reverted", "submittedAt": now - 86_400_000, "summary": "Send 1 STRK"
        ]
        let log: [String: Any] = ["version": 1, "scopes": [account.id: [row]]]
        try JSONSerialization.data(withJSONObject: log).write(to: dir.appendingPathComponent("activity.v1.json"))
        XCTAssertEqual(try core.activityFeeBackfill(accountId: account.id, nowMs: now), [hash])
        let record = try XCTUnwrap(try core.activity(accountId: account.id).first)
        XCTAssertFalse(activityNeedsObservation(record: record, nowMs: now))

        store.activeRecord = account
        await store.observeActivity()

        XCTAssertEqual(node.posts.filter { $0.method == "starknet_getTransactionStatus" }.count, 1)
        XCTAssertNotNil(store.observedAtMs[hash])
    }
}
