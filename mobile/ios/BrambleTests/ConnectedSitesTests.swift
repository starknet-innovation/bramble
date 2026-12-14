@testable import Bramble
import BrambleCore
import XCTest

/// Settings › Connected sites over a real core (wallet-core A9, the extension's
/// `connectedSitesFlow`): the list, a disconnect of one account or the whole site with the
/// extension's toasts, a refused revoke, a failed read that is never shown as no sites, the
/// entry names, and the open page's `accountsChanged` after a revoke.
@MainActor
final class ConnectedSitesTests: XCTestCase {
    private let alpha = "https://alpha.example"
    private let beta = "https://beta.example"

    private struct ReadFailed: Error {}

    /// Both accounts connected to `alpha`, the first also to `beta`; the first is active again.
    private func connected() async throws -> DappStoreFixture {
        let fixture = try await DappStoreFixture.make()
        try fixture.connect(alpha)
        try fixture.connect(beta)
        await fixture.store.select(id: fixture.other.id)
        try fixture.connect(alpha)
        await fixture.store.select(id: fixture.active.id)
        return fixture
    }

    private func sites(_ model: ConnectedSitesModel) throws -> [ConnectedSite] {
        guard case let .loaded(sites) = model.state else {
            XCTFail("expected a list, got \(model.state)")
            throw ReadFailed()
        }
        return sites
    }

    func testListsEverySiteWithItsAccounts() async throws {
        let fixture = try await connected()
        let model = ConnectedSitesModel.live(fixture.store)
        model.load()
        let sites = try sites(model)
        XCTAssertEqual(sites.map(\.origin), [alpha, beta])
        XCTAssertEqual(sites[0].accounts.map(\.id), [fixture.active.id, fixture.other.id])
        let entries = ConnectedSitesModel.entries(sites[0], records: fixture.store.allRecords, multisigs: [])
        XCTAssertEqual(entries.map(\.name), [fixture.active.displayName, fixture.other.displayName])
        XCTAssertEqual(entries.map(\.address), [fixture.active.address, fixture.other.address])
    }

    func testDisconnectingOneAccountKeepsTheSite() async throws {
        let fixture = try await connected()
        let model = ConnectedSitesModel.live(fixture.store)
        model.load()
        model.disconnect(origin: alpha, accountId: fixture.active.id)
        XCTAssertEqual(try sites(model).first?.accounts.map(\.id), [fixture.other.id])
        XCTAssertEqual(fixture.store.toast, "Account disconnected")
        XCTAssertEqual(fixture.store.toastTone, .success)
    }

    func testDisconnectAllRemovesTheSite() async throws {
        let fixture = try await connected()
        let model = ConnectedSitesModel.live(fixture.store)
        model.load()
        model.disconnect(origin: alpha, accountId: nil)
        XCTAssertEqual(try sites(model).map(\.origin), [beta])
        XCTAssertEqual(fixture.store.toast, "Site disconnected")
        model.disconnect(origin: beta, accountId: fixture.active.id)
        XCTAssertEqual(try sites(model), [], "the last account takes the site with it")
    }

    func testARefusedRevokeKeepsTheListAndSaysSo() async throws {
        let fixture = try await connected()
        let model = ConnectedSitesModel.live(fixture.store)
        model.load()
        let before = try sites(model)
        model.disconnect(origin: "not an origin", accountId: nil)
        XCTAssertEqual(try sites(model), before)
        XCTAssertEqual(fixture.store.toast, "Revoke failed")
        XCTAssertEqual(fixture.store.toastTone, .error)
    }

    func testAFailedReadIsNeverNoSitesAndRetries() {
        let unexpected: (String) -> Void = { XCTFail("no toast without a revoke: \($0)") }
        var fails = true
        let model = ConnectedSitesModel(
            read: {
                if fails { throw ReadFailed() }
                return []
            },
            revoke: { _, _ in [] },
            fail: unexpected,
            notify: unexpected
        )
        model.load()
        XCTAssertEqual(model.state, .failed)
        fails = false
        model.load()
        XCTAssertEqual(model.state, .loaded([]))
    }

    func testAnIdTheWalletNoLongerHoldsIsStillNamed() {
        let site = ConnectedSite(origin: alpha, accounts: [
            ConnectedAccount(id: "SN_MAIN:0x123", address: "0x123", multisig: false),
            ConnectedAccount(id: "SN_MAIN:0x456", address: "0x456", multisig: true)
        ])
        let entries = ConnectedSitesModel.entries(site, records: [], multisigs: [])
        XCTAssertEqual(entries.map(\.name), ["Account no longer in this wallet", "Multisig account"])
        XCTAssertEqual(entries.map(\.address), ["0x123", "0x456"])
    }

    func testARevokeTellsTheOpenPage() async throws {
        let fixture = try await connected()
        let sink = fixture.store.dappRequests
        sink.page.committed(alpha)
        var sent: [[String]] = []
        sink.page.emit = { _, accounts in sent.append(accounts) }
        // The page is given the active account, then loses it.
        let request = DappRequest(
            origin: alpha,
            id: "0f8fad5b-d9cb-469f-a165-70867728950e",
            method: "wallet_requestAccounts",
            params: nil
        )
        guard case .now = sink.answer(request, shown: fixture.store.network) else {
            XCTFail("a connected site is answered at once")
            return
        }
        let model = ConnectedSitesModel.live(fixture.store)
        model.disconnect(origin: alpha, accountId: fixture.active.id)
        XCTAssertEqual(sent, [[]])
        model.disconnect(origin: beta, accountId: nil)
        XCTAssertEqual(sent, [[]], "another site's revoke changes nothing this page sees")
    }
}
