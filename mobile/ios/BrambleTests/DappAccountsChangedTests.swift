@testable import Bramble
import BrambleCore
import XCTest

/// `accountsChanged` (wallet-core `docs/dapp-host.md`): after each wallet change the store re-reads
/// the open page's accounts through the sink, and the page hears only a list that differs from the
/// one it was last given. Driven through a real core and the store's own account calls.
@MainActor
final class DappAccountsChangedTests: XCTestCase {
    private let origin = "https://app.example.com"
    private var sent: [[String]] = []

    private struct Connected {
        let store: WalletStore
        let active: AccountRecord
        let other: AccountRecord
    }

    /// A two-account store with a page at `origin` the first account is connected to.
    private func connectedStore() async throws -> Connected {
        let fixture = try await DappStoreFixture.make()
        let sink = fixture.store.dappRequests
        sink.page.committed(origin)
        sink.page.emit = { [weak self] origin, accounts in
            XCTAssertEqual(origin, self?.origin)
            self?.sent.append(accounts)
        }
        try fixture.connect(origin)
        return Connected(store: fixture.store, active: fixture.active, other: fixture.other)
    }

    func testSelectingAnotherAccountTellsThePage() async throws {
        let connected = try await connectedStore()
        let (store, active, other) = (connected.store, connected.active, connected.other)
        await store.select(id: other.id)
        XCTAssertEqual(sent, [[]], "the newly active account is not connected")
        await store.select(id: active.id)
        XCTAssertEqual(sent, [[], [active.address]])
    }

    /// A navigation that starts and then fails leaves the document on screen: it still hears changes.
    func testAFailedNavigationKeepsThePageListening() async throws {
        let connected = try await connectedStore()
        connected.store.dappRequests.pageGone()
        await connected.store.select(id: connected.other.id)
        XCTAssertEqual(sent, [[]])
    }

    /// A new document on the same origin starts with nothing given.
    func testASameOriginCommitStartsOver() async throws {
        let connected = try await connectedStore()
        connected.store.dappRequests.page.committed(origin)
        await connected.store.select(id: connected.other.id)
        XCTAssertEqual(sent, [], "the new document was never given accounts and has none")
    }

    func testAddingAnAccountTellsThePage() async throws {
        let store = try await connectedStore().store
        try await store.addRegularAccount()
        XCTAssertEqual(sent, [[]])
    }

    func testANetworkSwitchTellsThePage() async throws {
        let store = try await connectedStore().store
        await store.switchNetwork(store.network == .mainnet ? .sepolia : .mainnet)
        XCTAssertEqual(sent, [[]])
    }

    func testHidingTheActiveAccountTellsThePage() async throws {
        let connected = try await connectedStore()
        let (store, active) = (connected.store, connected.active)
        await store.setHidden(true, for: active.id)
        XCTAssertEqual(sent, [[]], "the core moved the active account off the hidden one")
    }

    func testLockSendsEmptyAndUnlockSendsTheAccountsBack() async throws {
        let connected = try await connectedStore()
        let (store, active) = (connected.store, connected.active)
        store.lock()
        XCTAssertEqual(sent, [[]])
        try await store.unlock(password: DappStoreFixture.password)
        XCTAssertEqual(sent, [[], [active.address]])
    }

    func testAnUnchangedListSendsNothing() async throws {
        let connected = try await connectedStore()
        let (store, active) = (connected.store, connected.active)
        await store.saveLabel("Main", for: active.id)
        await store.select(id: active.id)
        XCTAssertEqual(sent, [])
    }

    func testAPageNeverGivenAccountsIsToldOnlyOnceItHasSome() async throws {
        let connected = try await connectedStore()
        let (store, active) = (connected.store, connected.active)
        // A new page at the same site: it was never given accounts.
        store.dappRequests.pageGone()
        store.dappRequests.page.committed(origin)
        store.lock()
        XCTAssertEqual(sent, [], "locked: nothing to tell a page that has nothing")
        try await store.unlock(password: DappStoreFixture.password)
        XCTAssertEqual(sent, [[active.address]])
    }

    func testNoPageHearsNothing() async throws {
        let connected = try await connectedStore()
        let (store, other) = (connected.store, connected.other)
        store.dappRequests.page.committed(nil)
        await store.select(id: other.id)
        store.lock()
        XCTAssertEqual(sent, [])
    }

    func testAccountResultsAreRead() throws {
        XCTAssertEqual(try DappPageAccounts.addresses(#"["0x1","0x2"]"#), ["0x1", "0x2"])
        XCTAssertEqual(
            try DappPageAccounts.addresses(#"{"accounts":[{"address":"0x1","networkId":"SN_MAIN"}],"ok":true}"#),
            ["0x1"]
        )
        XCTAssertEqual(try DappPageAccounts.addresses(#"{"accounts":[]}"#), [])
        XCTAssertThrowsError(try DappPageAccounts.addresses("true"))
        XCTAssertThrowsError(try DappPageAccounts.addresses(#"{"accounts":[{"id":"x"}]}"#))
    }
}
