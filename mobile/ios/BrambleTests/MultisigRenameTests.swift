@testable import Bramble
import BrambleCore
import XCTest

/// Renaming a shared account (`wallet.renameMultisig`, audit A7) through a real core and the
/// store's trim, as Manage's "Shared accounts" rows send it.
final class MultisigRenameTests: XCTestCase {
    private func wallet() throws -> MultisigWallet { try MultisigWallet.make(bundle: Bundle(for: Self.self)) }

    private func stored(_ wallet: MultisigWallet) throws -> MultisigRecord {
        try XCTUnwrap(try wallet.core.multisigs(network: .sepolia).first { $0.id == wallet.multisigId })
    }

    func testNameRoundTripsAndNoneClearsIt() throws {
        let wallet = try wallet()
        let renamed = try wallet.core.renameMultisig(multisigId: wallet.multisigId, name: "Treasury")
        XCTAssertEqual(renamed.name, "Treasury")
        XCTAssertEqual(try stored(wallet).name, "Treasury")
        XCTAssertEqual(multisigDisplayName(renamed), "Treasury")

        let cleared = try wallet.core.renameMultisig(multisigId: wallet.multisigId, name: nil)
        XCTAssertNil(cleared.name)
        XCTAssertEqual(multisigDisplayName(cleared), shortAddress(cleared.address))
    }

    func testUntrimmedOverLongAndUnknownAreRefused() throws {
        let wallet = try wallet()
        let limit = Int(multisigLimits().nameLength)
        for name in [" x", "x ", "", String(repeating: "a", count: limit + 1)] {
            let id = wallet.multisigId
            XCTAssertThrowsError(try wallet.core.renameMultisig(multisigId: id, name: name), name) { error in
                XCTAssertEqual(error as? CoreError, .InvalidInput(reason: "invalid Argent multisig rename request"))
            }
        }
        XCTAssertNoThrow(try wallet.core.renameMultisig(
            multisigId: wallet.multisigId,
            name: String(repeating: "a", count: limit)
        ))
        XCTAssertThrowsError(try wallet.core.renameMultisig(multisigId: "nope", name: "x"))
        wallet.core.lock()
        XCTAssertThrowsError(try wallet.core.renameMultisig(multisigId: wallet.multisigId, name: "x")) { error in
            XCTAssertEqual(error as? CoreError, .Locked)
        }
    }

    /// The store trims, sends a blank field as none, and answers with the extension's toast copy.
    @MainActor
    func testStoreTrimsAndClearsBlankNames() async throws {
        let wallet = try wallet()
        let store = WalletStore(core: wallet.core)
        let saved = try await store.coordination.renameShared(wallet.multisigId, name: "  Treasury \n")
        XCTAssertEqual(saved, "Name saved")
        XCTAssertEqual(try stored(wallet).name, "Treasury")
        let cleared = try await store.coordination.renameShared(wallet.multisigId, name: "   ")
        XCTAssertEqual(cleared, "Name cleared")
        XCTAssertNil(try stored(wallet).name)
    }
}
