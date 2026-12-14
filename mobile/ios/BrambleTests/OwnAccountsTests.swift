@testable import Bramble
import BrambleCore
import XCTest

/// "Find my other accounts" over the real core (`importOwnAccounts`): a held row is listed but
/// never picked, an own import adds and activates the pick, and a vault still in first-run
/// recovery refuses an own import.
@MainActor
final class OwnAccountsTests: XCTestCase {
    private static let phrase = "habit hope tip crystal because grunt nation idea electric witness alert like"
    private static let password = "a strong password"

    private func makeCore() throws -> WalletCore {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        let core = try WalletCore(dataDir: directory, clock: DeviceClock())
        try core.importWallet(password: Self.password, phrase: Self.phrase)
        return core
    }

    private func network(_ id: NetworkId) throws -> NetworkInfo {
        try XCTUnwrap(supportedNetworks().first { $0.network == id })
    }

    private func oz(_ index: UInt32) -> RecoverySelection {
        RecoverySelection(family: .openZeppelin, accountIndex: index, classHash: nil)
    }

    func testHeldRowsAreListedNotPickedAndAnOwnImportActivatesThePick() async throws {
        let core = try makeCore()
        _ = try core.restoreRecoveredAccounts(network: .sepolia, selections: [oz(0)])
        let driver = RecoveryScanDriver(core: core, rpc: RpcClient(transport: FixtureTransport(state: .unfunded)))
        await driver.start(on: try network(.sepolia))
        XCTAssertTrue(driver.complete)
        let held = try XCTUnwrap(driver.candidates.first { $0.family == .openZeppelin && $0.accountIndex == 0 })
        XCTAssertTrue(held.alreadyAdded)
        XCTAssertFalse(held.selectable)
        XCTAssertFalse(held.autoSelect)
        XCTAssertFalse(driver.toggle(held))
        XCTAssertFalse(driver.selected.contains(held.key))

        // An unused index past 0 is listed only when asked for by hand.
        await driver.scan(on: try network(.sepolia), manual: 1)
        let next = try XCTUnwrap(driver.candidates.first { $0.family == .openZeppelin && $0.accountIndex == 1 })
        XCTAssertTrue(driver.toggle(next))
        let added = try await driver.restore(on: try network(.sepolia), own: true)
        XCTAssertEqual(added, 1)
        XCTAssertEqual(try core.activeAccount()?.address, next.address)
        XCTAssertEqual(try core.allAccountRecords().count, 2)
    }

    func testAVaultInFirstRunRecoveryRefusesAnOwnImport() async throws {
        let core = try makeCore()
        let driver = RecoveryScanDriver(core: core, rpc: RpcClient(transport: FixtureTransport(state: .unfunded)))
        await driver.start(on: try network(.sepolia))
        let row = try XCTUnwrap(driver.candidates.first { $0.family == .openZeppelin && $0.accountIndex == 0 })
        XCTAssertTrue(driver.toggle(row))
        do {
            _ = try await driver.restore(on: try network(.sepolia), own: true)
            XCTFail("an own import during first-run recovery must be refused")
        } catch CoreError.InvalidInput(let reason) {
            XCTAssertEqual(reason, "finish finding your accounts first")
        }
        XCTAssertTrue(try core.recoveryPending())
    }
}
