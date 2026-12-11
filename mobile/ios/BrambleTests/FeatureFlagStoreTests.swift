@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// Remote feature flags: the real core over a fresh directory decides what is fetched; a scripted
/// core stands in only where a signed kill is needed, since only the publisher's key can sign one.
@MainActor
final class FeatureFlagStoreTests: XCTestCase {
    private static let now: Double = 1_800_000_000_000
    private static let url = "https://flags.bramble.fi/v1/production.json"

    private func directory() throws -> String {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.path
    }

    private func store(_ flags: any FeatureFlagsProtocol, _ transport: any PortfolioTransport) -> FeatureFlagStore {
        FeatureFlagStore(flags: flags, transport: transport) { Self.now }
    }

    func testFailedFetchKeepsSwapVisible() async throws {
        let transport = AvnuStub()
        transport.offline = true
        let flags = store(FeatureFlags(dataDir: try directory()), transport)
        XCTAssertTrue(flags.enabled(FeatureFlagStore.swap, on: .mainnet))
        await flags.refresh()
        XCTAssertEqual(transport.urls, [Self.url])
        XCTAssertTrue(flags.enabled(FeatureFlagStore.swap, on: .mainnet))
        XCTAssertTrue(flags.enabled(FeatureFlagStore.swap, on: .sepolia))
    }

    func testKilledHidesSwap() async {
        let flags = store(KillingFlags(), AvnuStub())
        XCTAssertTrue(flags.enabled(FeatureFlagStore.swap, on: .mainnet))
        await flags.refresh()
        XCTAssertFalse(flags.enabled(FeatureFlagStore.swap, on: .mainnet))
    }

    func testForegroundRequestsOnceWhileOutstanding() async throws {
        let replies = AvnuStub()
        replies.offline = true
        let transport = HeldTransport(replies)
        let flags = store(FeatureFlags(dataDir: try directory()), transport)
        let foreground = Task { await flags.whileForeground() }
        await transport.waitForHeld()
        // A second trigger while the first is outstanding: the core hands out nothing (a request
        // it did hand out would be held, and this would never return).
        await flags.refresh()
        foreground.cancel()
        transport.release()
        await foreground.value
        XCTAssertEqual(replies.urls, [Self.url])
        XCTAssertTrue(flags.enabled(FeatureFlagStore.swap, on: .mainnet))
    }
}

/// A core that accepts any reply as a document killing swap, as a signed kill would read.
private final class KillingFlags: FeatureFlagsProtocol, @unchecked Sendable {
    private static let maxBodyBytes: UInt64 = 16_384
    private static let deadlineMs: UInt64 = 10_000
    private let lock = NSLock()
    private var killed = false

    func refresh(nowMs _: Double, force _: Bool) -> HttpRequest? {
        HttpRequest(
            method: .get,
            url: "https://flags.example/v1/production.json",
            headers: [],
            body: nil,
            maxBodyBytes: Self.maxBodyBytes,
            deadlineMs: Self.deadlineMs
        )
    }

    func answer(outcome _: HttpOutcome, nowMs _: Double) -> String {
        lock.withLock { killed = true }
        return "accepted"
    }

    func snapshot(chain _: String?, version _: String?, nowMs _: Double) -> FeatureFlagSnapshot {
        let off = lock.withLock { killed }
        return FeatureFlagSnapshot(
            flags: [FeatureFlagStore.swap: !off],
            killed: [],
            sequence: off ? 1 : nil,
            source: off ? .remote : .bundled
        )
    }
}
