@testable import Bramble
import BrambleCore
import XCTest

/// Names the test bundle, where the accounts fixtures live.
private final class FixtureBundle {}

/// A real store with two accounts on its network, the first active, for the dapp host tests
/// (`accountsChanged`, connected sites). Sites connect through the sink's card, as the browser does.
@MainActor
struct DappStoreFixture {
    private struct NotHeld: Error {}

    static let password = "a strong password"
    private static let requestId = "0f8fad5b-d9cb-469f-a165-70867728950e"

    let store: WalletStore
    let active: AccountRecord
    let other: AccountRecord

    /// The published parity phrase the accounts fixtures use; public, never a real wallet.
    private static func phrase() throws -> String {
        struct Families: Decodable { let mnemonic: String }
        let url = try XCTUnwrap(Bundle(for: FixtureBundle.self).url(
            forResource: "accounts-parity-families-mainnet",
            withExtension: "json"
        ))
        return try JSONDecoder().decode(Families.self, from: Data(contentsOf: url)).mnemonic
    }

    static func make() async throws -> Self {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        let core = try WalletCore(dataDir: directory, clock: DeviceClock())
        let wallet = WalletStore(core: core)
        try await wallet.importWallet(phrase: try Self.phrase(), password: Self.password)
        _ = try core.restoreRecoveredAccounts(network: wallet.network, selections: [
            RecoverySelection(family: .openZeppelin, accountIndex: 0, classHash: nil),
            RecoverySelection(family: .openZeppelin, accountIndex: 1, classHash: nil)
        ])
        await wallet.finishOnboarding()
        let first = try XCTUnwrap(wallet.activeRecord)
        let second = try XCTUnwrap(wallet.records.first { $0.id != first.id })
        return Self(store: wallet, active: first, other: second)
    }

    /// Connects the active account to `origin` through its card.
    func connect(_ origin: String) throws {
        let sink = store.dappRequests
        let request = DappRequest(origin: origin, id: Self.requestId, method: "wallet_requestAccounts", params: nil)
        guard case .held = sink.answer(request, shown: store.network) else {
            XCTFail("a first connect raises a card")
            throw NotHeld()
        }
        let card = try XCTUnwrap(sink.cards.first)
        XCTAssertEqual(sink.approve(card, accountId: try XCTUnwrap(store.activeRecord).id).count, 1)
    }
}
