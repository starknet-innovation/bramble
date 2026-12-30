@testable import Bramble
import BrambleCore
import XCTest

/// The silent refresh a shared account's view runs on open (`refreshMultisig`, audits A8/A20), as
/// `CoordinationStore.refreshShared` drives it: the authority read, the stale-intent read through
/// the app's endpoint loop, then the core's reconcile, over the fixture node.
final class MultisigRefreshTests: XCTestCase {
    private func wallet() throws -> MultisigWallet { try MultisigWallet.make(bundle: Bundle(for: Self.self)) }

    private func refresh(_ wallet: MultisigWallet, via transport: RpcTransport) async throws -> MultisigRecord {
        let core = wallet.core, id = wallet.multisigId
        let authority = try await ChainReads.authority(of: wallet.address, on: wallet.network, via: transport)
        let stale = try core.multisigRefreshRead(multisigId: id, nowMs: MultisigWallet.nowMs)
        _ = try await ChainReads.multisig(on: wallet.network, via: transport) { stale } status: { $0.status() }
        return try core.refreshMultisig(read: authority, signers: nil, stale: stale)
    }

    func testRefreshAgainstTheChainKeepsTheCurrentConfig() async throws {
        let wallet = try wallet()
        let refreshed = try await refresh(wallet, via: wallet.node)
        XCTAssertTrue(refreshed.hasCurrentConfig)
        XCTAssertEqual(refreshed.threshold, 2)
        let again = try await refresh(wallet, via: wallet.node)
        XCTAssertEqual(again, refreshed, "a second refresh against the same chain changes nothing")
    }

    func testUnreachableChainLeavesTheRecordUnchanged() async throws {
        let wallet = try wallet()
        let before = try await refresh(wallet, via: wallet.node)
        let after = try await refresh(wallet, via: DeadNode())
        XCTAssertEqual(after, before)
    }

    /// An open intent frozen on another authority is stored stale, so no card offers Sign on it.
    func testIntentOnAnotherAuthorityIsMarkedStale() async throws {
        let wallet = try wallet()
        _ = try await refresh(wallet, via: wallet.node)
        guard case .proposed(let id) = try await wallet.propose() else {
            XCTFail("proposed")
            return
        }
        XCTAssertEqual(try wallet.stored().first { $0.id == id }?.state, .collecting)
        wallet.node.threshold = 1
        _ = try await refresh(wallet, via: wallet.node)
        XCTAssertEqual(try wallet.stored().first { $0.id == id }?.state, .stale)
    }

    /// Removal waits for an open intent, then asks for a second press before dropping its history.
    func testRemovalIsGuarded() async throws {
        let wallet = try wallet()
        let core = wallet.core, id = wallet.multisigId
        _ = try await refresh(wallet, via: wallet.node)
        guard case .proposed = try await wallet.propose() else {
            XCTFail("proposed")
            return
        }
        for confirmed in [false, true] {
            XCTAssertThrowsError(try core.removeMultisig(id: id, confirmHistoryRemoval: confirmed)) { error in
                XCTAssertEqual(
                    describeRefusal(error),
                    "This multisig already has a transaction in flight. Wait for it to settle."
                )
            }
        }
        wallet.node.threshold = 1
        _ = try await refresh(wallet, via: wallet.node)
        XCTAssertThrowsError(try core.removeMultisig(id: id, confirmHistoryRemoval: false)) { error in
            guard case .MultisigRemovalUnconfirmed? = error as? CoreError else {
                XCTFail("asks for a second press")
                return
            }
            XCTAssertEqual(describeRefusal(error), "Press again to delete this multisig's history.")
        }
        try core.removeMultisig(id: id, confirmHistoryRemoval: true)
        XCTAssertTrue(try core.multisigs(network: .sepolia).isEmpty)
    }

    func testLockedOrMissingRecordThrows() async throws {
        let wallet = try wallet()
        let authority = try await ChainReads.authority(of: wallet.address, on: wallet.network, via: wallet.node)
        try wallet.core.removeMultisig(id: wallet.multisigId, confirmHistoryRemoval: true)
        XCTAssertThrowsError(try wallet.core.refreshMultisig(read: authority, signers: nil, stale: nil))
        wallet.core.lock()
        XCTAssertThrowsError(try wallet.core.refreshMultisig(read: authority, signers: nil, stale: nil)) { error in
            XCTAssertEqual(error as? CoreError, .Locked)
        }
    }
}

/// A node no request reaches, as with no network.
private struct DeadNode: RpcTransport {
    func post(_: String, to _: URL, write _: Bool) throws -> String { throw URLError(.notConnectedToInternet) }
}
