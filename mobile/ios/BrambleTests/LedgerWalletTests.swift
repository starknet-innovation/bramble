@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// Ledger onboarding and Add account over a real core and an offline Starknet node.
@MainActor
final class LedgerWalletTests: XCTestCase {
    private static let key0 = "0x23156521d2acf1de4e36ff383f1281437cace4bf231a547a7f9f4aff7cc409d"

    private static let readyKey = "0x64f0159222d0f6468f10db7eb536888f90432122d34336120d04fad77424a86"

    private func store(rpc: RpcClient = RpcClient()) throws -> WalletStore {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        return WalletStore(core: try WalletCore(dataDir: dir.path, clock: DeviceClock()), rpc: rpc)
    }

    private func request() throws -> LedgerAccountRequest {
        try XCTUnwrap(ledgerAccountCandidates(
            network: .sepolia,
            family: .openZeppelin,
            keys: [LedgerKey(scheme: .bramble, accountIndex: 0, publicKeyX: Self.key0)]
        ).first).request
    }

    func testNoPicksCreatesNothingAndThrows() async throws {
        let store = try store()
        do {
            try await store.createLedgerWallet(password: testPassword, requests: [])
            XCTFail("an empty pick list must not finish onboarding")
        } catch LedgerWalletError.noAccounts {
            XCTAssertEqual(store.core.status(), .noWallet)
        }
    }

    func testAPickThatFailsAfterTheVaultExistsIsReportedNotThrown() async throws {
        let store = try store()
        let pick = try request()
        // The same account twice: the core refuses the second add.
        try await store.createLedgerWallet(password: testPassword, requests: [pick, pick])
        XCTAssertNotEqual(store.core.status(), .noWallet)
        XCTAssertEqual(store.toast, WalletStore.ledgerNotAdded(1))
        XCTAssertEqual(store.toastTone, .error)
    }

    func testDeployedBraavosCanCreateAndJoinALedgerWallet() async throws {
        let node = MockNode()
        node.callResult = ["0x0", "0x0"]
        let candidate = try braavos()
        let first = try store(rpc: RpcClient(transport: node))
        try await first.createLedgerWallet(password: testPassword, requests: [candidate.request])
        XCTAssertEqual(try first.core.activeAccount()?.address, candidate.address)

        let existing = try store(rpc: RpcClient(transport: node))
        let previous = existing.network
        existing.network = .mainnet
        defer { existing.network = previous }
        try await existing.createLedgerWallet(password: testPassword, requests: [request()])
        try await existing.addLedgerAccounts([candidate.request])
        XCTAssertEqual(try existing.core.activeAccount()?.address, candidate.address)
        XCTAssertEqual(try existing.core.activeAccount()?.ledger, true)
        XCTAssertEqual(node.posts.filter { $0.method == "starknet_getClassHashAt" }.count, 2)
        XCTAssertTrue(node.posts.allSatisfy { !$0.write })
    }

    func testBraavosWithoutActivityOrWithAnUnreachableNodeIsRefused() async throws {
        for offline in [false, true] {
            let node = MockNode()
            node.deployed = false
            node.callResult = ["0x0", "0x0"]
            if offline { node.unreachable = Set(try sepolia().rpcUrls.compactMap(URL.init(string:))) }
            let store = try store(rpc: RpcClient(transport: node))
            let candidate = try braavos()
            do {
                try await store.createLedgerWallet(password: testPassword, requests: [candidate.request])
                XCTFail("Braavos must prove activity")
            } catch {
                XCTAssertEqual(describe(error), offline
                    ? "Couldn't reach the network, try again"
                    : "No Braavos account found for this key.")
                XCTAssertEqual(store.core.status(), .noWallet)
            }

            let bramble = try request()
            try await store.createLedgerWallet(password: testPassword, requests: [bramble])
            let argent = LedgerAccountRequest(
                network: .sepolia, family: .argent, scheme: .ready, accountIndex: 0, publicKeyX: Self.readyKey
            )
            let previous = store.network
            store.network = .mainnet
            defer { store.network = previous }
            do {
                try await store.addLedgerAccounts([argent, candidate.request])
                XCTFail("Add account must also require activity")
            } catch {
                XCTAssertEqual(Set(store.allRecords.map(\.family)), [.openZeppelin, .argent])
                XCTAssertEqual(try store.core.activeAccount()?.family, .argent)
            }
        }
    }

    func testExistingFamiliesSkipTheActivityRead() async throws {
        let node = MockNode()
        let store = try store(rpc: RpcClient(transport: node))
        let argent = LedgerAccountRequest(
            network: .sepolia, family: .argent, scheme: .ready, accountIndex: 0, publicKeyX: Self.readyKey
        )
        try await store.createLedgerWallet(password: testPassword, requests: [request(), argent])
        XCTAssertEqual(Set(try store.core.accountRecords(network: .sepolia).map(\.family)), [.openZeppelin, .argent])
        XCTAssertTrue(node.posts.isEmpty)
    }

    private func braavos() throws -> LedgerCandidate {
        try XCTUnwrap(ledgerAccountCandidates(
            network: .sepolia,
            family: .braavos,
            keys: [LedgerKey(scheme: .ready, accountIndex: 0, publicKeyX: Self.readyKey)]
        ).first)
    }

    func testTheSharedSignerNeverAsksForBluetoothUntilALedgerIsUsed() {
        // WalletShell and lock() touch LedgerSigner.shared at launch; its scanner must not create a
        // CBCentralManager (the permission prompt) until a Ledger screen or signature reads it.
        let scanner = LedgerBleScanner()
        let signer = LedgerSigner(scanner: scanner) { _ in throw LedgerLinkError.failed }
        signer.close()
        signer.finish()
        XCTAssertFalse(scanner.awake)
    }
}
