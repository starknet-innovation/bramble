@testable import Bramble
import BrambleCore
import XCTest

/// "Find my other accounts" over the real core (`importOwnAccounts`): a held row is listed but
/// never picked, an own import adds and activates the pick, and a vault still in first-run
/// recovery refuses an own import. Then the address finder (A15b/c) against a scripted node
/// answering `extension-address-import.jsonl`'s "argent on this wallet's ladder": where each round
/// goes, what a match lists, and that the write proves the address again.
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

    // MARK: Address finder

    private struct Find: Decodable {
        struct Reading: Decodable { let classHash: String; let ownerPublicKey: String }
        struct Answer: Decodable { let candidate: Candidate }
        struct Candidate: Decodable { let account: Account }
        struct Account: Decodable { let address: String; let id: String }
        struct Row: Decodable { let title: String }

        let name: String
        let address: String
        let reading: Reading
        let answer: Answer
        let row: Row
    }

    private func found() throws -> Find {
        let bundle = Bundle(for: Self.self)
        let url = try XCTUnwrap(bundle.url(forResource: "extension-address-import", withExtension: "jsonl"))
        let lines = try String(contentsOf: url, encoding: .utf8).split(separator: "\n")
        let row = try XCTUnwrap(lines.first { $0.contains("\"argent on this wallet's ladder\"") })
        return try JSONDecoder().decode(Find.self, from: Data(row.utf8))
    }

    /// A Mainnet wallet holding OpenZeppelin 0, as the extension's capture starts from.
    private func mainnetCore() throws -> WalletCore {
        let core = try makeCore()
        _ = try core.restoreRecoveredAccounts(network: .mainnet, selections: [oz(0)])
        return core
    }

    /// The lookup's two sources on Mainnet, as the core names them.
    private func sources(_ core: WalletCore, _ address: String) throws -> (primary: [String], witness: String) {
        let lookup = try AddressLookup(wallet: core, network: .mainnet, address: address)
        return (lookup.primaryRpcUrls(), lookup.witnessRpcUrl())
    }

    private func driver(_ core: WalletCore, _ node: AddressLookupNode) -> RecoveryScanDriver {
        RecoveryScanDriver(core: core, rpc: RpcClient(transport: node))
    }

    func testTheFinderSaysWhatIsWrongWithTheInput() async throws {
        let core = try mainnetCore()
        let fixture = try found()
        let offline = AddressLookupNode(address: "", classHash: "", offline: true) { _ in "0x0" }
        let finder = driver(core, offline)
        let mainnet = try network(.mainnet)
        let notAddress = await finder.find("nonsense", on: mainnet)
        XCTAssertEqual(notAddress, "That doesn't look like a Starknet address.")
        let unreachable = await finder.find(fixture.address, on: mainnet)
        XCTAssertEqual(unreachable, "Couldn't check this account. Try again.")
        XCTAssertTrue(finder.found.isEmpty)
        XCTAssertFalse(finder.finding)
    }

    func testAFoundAccountIsPickedAndTheWriteProvesItAgain() async throws {
        let core = try mainnetCore()
        let fixture = try found()
        let (primary, witness) = try sources(core, fixture.address)
        let node = AddressLookupNode(address: fixture.address, classHash: fixture.reading.classHash) { _ in
            fixture.reading.ownerPublicKey
        }
        let finder = driver(core, node)
        let mainnet = try network(.mainnet)
        let line = await finder.find("  \(fixture.address)\n", on: mainnet)
        XCTAssertEqual(line, "Found \(fixture.row.title).")
        let row = try XCTUnwrap(finder.candidates.first(where: \.byAddress))
        XCTAssertTrue(finder.selected.contains(row.key))
        XCTAssertEqual(finder.selections.first?.address, fixture.answer.candidate.account.address)

        let added = try await finder.restore(on: mainnet, own: true)
        XCTAssertEqual(added, 1)
        let ownerReads = { node.posts.filter { $0.url == witness && $0.method == "starknet_getClassHashAt" }.count }
        XCTAssertEqual(ownerReads(), 2, "the write looked the address up again")
        let account = fixture.answer.candidate.account
        let record = try XCTUnwrap(core.allAccountRecords().first { $0.address == account.address })
        XCTAssertEqual(record.id, account.id)

        // Witness bodies went to the witness alone; primary bodies never did, and nothing went
        // anywhere else.
        let posted = node.posts.filter { $0.method != "starknet_chainId" }
        XCTAssertFalse(primary.contains(witness))
        XCTAssertTrue(posted.allSatisfy { $0.url == witness || primary.contains($0.url) })
        XCTAssertFalse(posted.contains { $0.url == witness && $0.selector == AddressLookupNode.getGuardian })
        XCTAssertTrue(posted.contains { primary.contains($0.url) && $0.selector == AddressLookupNode.getGuardian })
        XCTAssertTrue(posted.contains { primary.contains($0.url) && $0.method == "starknet_getClassHashAt" })
    }

    func testSourcesThatDisagreeFindNothingAndWriteNothing() async throws {
        let core = try mainnetCore()
        let fixture = try found()
        let (_, witness) = try sources(core, fixture.address)
        let node = AddressLookupNode(address: fixture.address, classHash: fixture.reading.classHash) { url in
            url == witness ? "0x123" : fixture.reading.ownerPublicKey
        }
        let finder = driver(core, node)
        let before = try core.allAccountRecords().count
        let line = await finder.find(fixture.address, on: try network(.mainnet))
        XCTAssertEqual(line, "Couldn't confirm this account. Try again.")
        XCTAssertTrue(finder.found.isEmpty)
        XCTAssertTrue(finder.selections.isEmpty)
        XCTAssertEqual(try core.allAccountRecords().count, before)
    }

    func testARestartDropsRowsFoundByAddress() async throws {
        let core = try mainnetCore()
        let fixture = try found()
        let node = AddressLookupNode(address: fixture.address, classHash: fixture.reading.classHash) { _ in
            fixture.reading.ownerPublicKey
        }
        let finder = driver(core, node)
        let mainnet = try network(.mainnet)
        _ = await finder.find(fixture.address, on: mainnet)
        XCTAssertEqual(finder.found.count, 1)
        await finder.start(on: mainnet)
        XCTAssertTrue(finder.found.isEmpty)
        XCTAssertFalse(finder.candidates.contains(where: \.byAddress))
        XCTAssertTrue(finder.selections.allSatisfy { $0.address == nil })
    }

    func testARefusedProofAtWriteTimeWritesNothingAndIsNotRetried() async throws {
        let core = try mainnetCore()
        let fixture = try found()
        let (_, witness) = try sources(core, fixture.address)
        let node = AddressLookupNode(address: fixture.address, classHash: fixture.reading.classHash) { _ in
            fixture.reading.ownerPublicKey
        }
        let finder = driver(core, node)
        let mainnet = try network(.mainnet)
        _ = await finder.find(fixture.address, on: mainnet)
        XCTAssertEqual(finder.selections.count, 1)
        // The witness now disagrees: the proof the write takes again is refused.
        node.setOwner("0x123", at: witness)
        let before = try core.allAccountRecords().count
        do {
            _ = try await finder.restore(on: mainnet, own: true)
            XCTFail("a refused proof must stop the write")
        } catch {
            let line = RecoveryScanDriver.failure(error, context: "Account recovery failed")
            XCTAssertEqual(line, "Couldn't confirm this account. Try again.")
        }
        XCTAssertEqual(try core.allAccountRecords().count, before)
        let witnessReads = node.posts.filter { $0.url == witness && $0.method == "starknet_getClassHashAt" }
        XCTAssertEqual(witnessReads.count, 2, "one lookup to find, one to prove again, no retry")
        XCTAssertFalse(finder.restoring)
    }

    func testARestartDuringTheWriteDropsIt() async throws {
        let core = try mainnetCore()
        let fixture = try found()
        let node = AddressLookupNode(address: fixture.address, classHash: fixture.reading.classHash) { _ in
            fixture.reading.ownerPublicKey
        }
        let finder = driver(core, node)
        let mainnet = try network(.mainnet)
        _ = await finder.find(fixture.address, on: mainnet)
        XCTAssertEqual(finder.selections.count, 1)
        // A network switch or leaving the screen restarts the search while the write proves again.
        node.onNextPost { await MainActor.run { _ = finder.cancel() } }
        let before = try core.allAccountRecords().count
        do {
            _ = try await finder.restore(on: mainnet, own: true)
            XCTFail("a restart must drop the write")
        } catch {
            XCTAssertTrue(error is RecoveryScanDriver.RestoreInterrupted)
        }
        XCTAssertEqual(try core.allAccountRecords().count, before)
        XCTAssertTrue(finder.selections.isEmpty)
    }
}
