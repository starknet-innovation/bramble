@testable import Bramble
import BrambleCore
import XCTest

/// Answers the endpoint probe as mainnet and the fake relay reads (`relay_ok` with `ok-<id>`,
/// `relay_fail` unanswered); every other read fails, so history goes unavailable.
private final class RelayTransport: PortfolioTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var bodies: [String] = []
    /// Runs before a relay read is answered (the lock-mid-read case).
    var beforeRelay: (@Sendable () async -> Void)?

    var relayPosts: [String] {
        lock.lock()
        defer { lock.unlock() }
        return bodies
    }

    func perform(_ request: HttpRequest) async -> HttpOutcome {
        let body = request.body ?? ""
        if body.contains("starknet_chainId"),
           let id = (try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])?["id"] as? Int {
            return Self.ok(#"{"jsonrpc":"2.0","id":\#(id),"result":"0x534e5f4d41494e"}"#)
        }
        guard body.contains("relay_") else { return .unanswered }
        lock.lock()
        bodies.append(body)
        lock.unlock()
        await beforeRelay?()
        guard body.contains("relay_ok"),
              let id = (try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])?["id"] as? Int
        else { return .unanswered }
        return Self.ok("ok-\(id)")
    }

    private static func ok(_ text: String) -> HttpOutcome {
        HttpOutcome(status: PortfolioEndpoints.httpOK, retryAfter: nil, body: Data(text.utf8), timedOut: false)
    }
}

/// A scripted `RelaySignatureRefresh`: its first reads, then one step per answer, recording each.
private final class FakeRefresh: RelaySignatureRefresh, @unchecked Sendable {
    let first: [RpcRequest]
    var steps: [RelayRefreshStep]
    var answers: [[RpcResponse]] = []

    init(first: [RpcRequest], steps: [RelayRefreshStep]) {
        self.first = first
        self.steps = steps
        super.init(noHandle: NoHandle())
    }

    @available(*, unavailable)
    required init(unsafeFromHandle _: UInt64) {
        fatalError("a fake has no handle")
    }

    override func requests() -> [RpcRequest] { first }

    override func answer(responses: [RpcResponse]) -> RelayRefreshStep {
        answers.append(responses)
        return steps.removeFirst()
    }
}

@MainActor
final class RelaySignatureTests: XCTestCase {
    private var directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    override func setUp() {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
    }

    private static func row(_ hash: String, _ status: RelaySignatureStatus = .signed) -> RelaySignatureRow {
        RelaySignatureRow(
            messageHash: hash,
            origin: "https://app.example",
            status: status,
            checkable: true,
            callCount: 1,
            signedAtMs: 1_790_251_200_000,
            executeBefore: nil,
            statusText: "Not seen on chain",
            note: "Not seen on chain yet. A relayer may still be able to submit it.",
            signed: "",
            validUntil: "",
            fee: "",
            label: "Signed for https://app.example. Not seen on chain"
        )
    }

    private static func request(_ id: UInt64, _ method: String) -> RpcRequest {
        RpcRequest(id: id, body: #"{"jsonrpc":"2.0","id":\#(id),"method":"\#(method)"}"#, maxResponseBytes: 1_024)
    }

    private func store(
        transport: RelayTransport,
        cached: [RelaySignatureRow] = [],
        refresh: RelaySignatureRefresh? = nil
    ) throws -> PortfolioStore {
        let files = PortfolioFiles(directory: directory)
        let core = try WalletCore(dataDir: directory.appendingPathComponent("core").path, clock: DeviceClock())
        return PortfolioStore(
            activity: core.activityBook(),
            explorerAllowed: { _, _ in false },
            files: files,
            transport: transport,
            relayRows: { _ in cached },
            relayRefresh: { _, _ in refresh }
        )
    }

    private func load(_ store: PortfolioStore) async throws {
        let network = try XCTUnwrap(supportedNetworks().first { $0.network == .mainnet })
        let address = PortfolioStubResponder.account
        let account = AccountRecord(
            id: try activityAccountId(network: .mainnet, address: address),
            network: .mainnet,
            family: .openZeppelin,
            classHash: "0x1",
            accountIndex: 0,
            address: address,
            publicKey: "0x1",
            deploymentSalt: nil,
            label: nil,
            displayName: "Account 1",
            shortAddress: accountLabel(address: address),
            typeLabel: nil,
            authorizationShape: "stark-pair",
            groupId: nil,
            active: true,
            hidden: false,
            imported: false,
            preFixReadyKey: false
        )
        await store.load(account: account, network: network)
    }

    func testCachedRowsShowAndNothingDuePostsNothing() async throws {
        let transport = RelayTransport()
        let store = try store(transport: transport, cached: [Self.row("0xa")])
        try await load(store)
        await store.refreshActivity(force: false)
        XCTAssertEqual(store.relays.map(\.messageHash), ["0xa"])
        XCTAssertTrue(transport.relayPosts.isEmpty)
    }

    func testEveryReadIsAnsweredAcrossTheLoop() async throws {
        let transport = RelayTransport()
        let refresh = FakeRefresh(
            first: [Self.request(1, "relay_ok"), Self.request(2, "relay_fail")],
            steps: [.read(requests: [Self.request(3, "relay_ok")]), .done(rows: [Self.row("0xb", .nonceUsed)])]
        )
        let store = try store(transport: transport, cached: [Self.row("0xa")], refresh: refresh)
        try await load(store)
        await store.refreshActivity(force: false)
        XCTAssertEqual(refresh.answers, [
            [RpcResponse(id: 1, body: "ok-1"), RpcResponse(id: 2, body: "")],
            [RpcResponse(id: 3, body: "ok-3")]
        ])
        XCTAssertEqual(store.relays.map(\.messageHash), ["0xb"])
    }

    func testReadLandingAfterLockIsDropped() async throws {
        let transport = RelayTransport()
        let refresh = FakeRefresh(first: [Self.request(1, "relay_ok")], steps: [.done(rows: [Self.row("0xb")])])
        let store = try store(transport: transport, cached: [Self.row("0xa")], refresh: refresh)
        transport.beforeRelay = { await MainActor.run { store.lock() } }
        try await load(store)
        await store.refreshActivity(force: false)
        XCTAssertEqual(transport.relayPosts.count, 1)
        XCTAssertTrue(refresh.answers.isEmpty)
        XCTAssertTrue(store.relays.isEmpty)
    }

    func testLockClearsRows() async throws {
        let store = try store(transport: RelayTransport(), cached: [Self.row("0xa")])
        try await load(store)
        await store.refreshActivity(force: false)
        XCTAssertFalse(store.relays.isEmpty)
        store.lock()
        XCTAssertTrue(store.relays.isEmpty)
    }
}
