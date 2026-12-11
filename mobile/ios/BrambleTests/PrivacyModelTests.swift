@testable import Bramble
import BrambleCore
import XCTest

/// `PrivacyModel` and the transport around the core's read plan: scope guards, lock, Sepolia,
/// failures, and that no viewing key is ever visible to Swift state.
@MainActor
final class PrivacyModelTests: XCTestCase {
    private func script(_ id: String) throws -> [String: Any] {
        let wire = try privacyFixture("wire", rows: ["cases"])
        let cases = try XCTUnwrap(wire["cases"] as? [[String: Any]])
        return try XCTUnwrap(cases.first { $0["id"] as? String == id }?["script"] as? [String: Any])
    }

    func testSepoliaSettlesUnconfiguredWithoutAPlan() async throws {
        let service = ScriptedPrivacyService(script: [:])
        let model = PrivacyModel()
        let network = try sepolia()
        let core = try unlockedCore()
        let accountId = try ozRecord(core, .sepolia).id
        await model.refresh(
            core: core,
            network: network,
            accountId: accountId,
            preferences: TokenPreferences(persisted: nil),
            rpc: service,
            transports: (service, service)
        )
        XCTAssertEqual(model.reading, .unconfigured)
        XCTAssertTrue(service.bodies.isEmpty)
    }

    func testAFailedReadIsUnavailableAndAResetDropsState() async throws {
        let service = ScriptedPrivacyService(script: try script("server-500"))
        let model = PrivacyModel()
        let core = try unlockedCore()
        let accountId = try mainnetAccountId(core)
        try await model.refresh(
            core: core,
            network: mainnet(),
            accountId: accountId,
            preferences: TokenPreferences(persisted: nil),
            rpc: service,
            transports: (service, service)
        )
        XCTAssertEqual(model.reading, .failed)
        XCTAssertEqual(privacyStatus(network: .mainnet, reading: model.reading), .unavailable)
        model.reset()
        XCTAssertEqual(model.reading, .idle)
        XCTAssertNil(model.state)
    }

    func testAnotherWalletsPoolKeyEndsTheReadAsOtherWalletBeforeDiscovery() async throws {
        let service = ScriptedPrivacyService(script: try script("one-token"), poolKey: "0x7")
        let model = PrivacyModel()
        let core = try unlockedCore()
        try await model.refresh(
            core: core,
            network: mainnet(),
            accountId: mainnetAccountId(core),
            preferences: TokenPreferences(persisted: nil),
            rpc: service,
            transports: (service, service)
        )
        XCTAssertEqual(model.reading, .otherWallet)
        XCTAssertNil(model.state)
        XCTAssertTrue(service.bodies.isEmpty, "no request carries the viewing key")
        XCTAssertEqual(privacyStatus(network: .mainnet, reading: model.reading), .otherWallet)
    }

    func testALockedCoreNeverStartsARead() async throws {
        let core = try unlockedCore()
        let accountId = try mainnetAccountId(core)
        core.lock()
        let service = ScriptedPrivacyService(script: try script("one-token"))
        let model = PrivacyModel()
        try await model.refresh(
            core: core,
            network: mainnet(),
            accountId: accountId,
            preferences: TokenPreferences(persisted: nil),
            rpc: service,
            transports: (service, service)
        )
        XCTAssertEqual(model.reading, .failed)
        XCTAssertTrue(service.bodies.isEmpty)
    }

    func testSwiftStateNeverHoldsTheViewingKey() async throws {
        let wire = try privacyFixture("wire", rows: [])
        let keys = try XCTUnwrap(wire["viewingKeys"] as? [String: Any])
        let account0 = try XCTUnwrap((keys["accounts"] as? [[String: Any]])?.first?["viewingKey"] as? String)
        let service = ScriptedPrivacyService(script: try script("one-token"))
        let model = PrivacyModel()
        let core = try unlockedCore()
        let accountId = try mainnetAccountId(core)
        try await model.refresh(
            core: core,
            network: mainnet(),
            accountId: accountId,
            preferences: TokenPreferences(persisted: nil),
            rpc: service,
            transports: (service, service)
        )
        let observable = "\(model.reading) \(String(describing: model.state))"
        XCTAssertFalse(observable.contains(String(account0.dropFirst(2))))
        // It does leave inside the opaque discovery bodies, as the extension's fetch sends it.
        XCTAssertTrue(service.bodies.contains { String(bytes: $0.1, encoding: .utf8)?.contains(account0) == true })
    }

    func testAQuietReReadKeepsTheReadingAndThePoll() async throws {
        let core = try unlockedCore()
        let accountId = try mainnetAccountId(core)
        let good = ScriptedPrivacyService(script: try script("one-token"))
        let failing = ScriptedPrivacyService(script: try script("server-500"))
        let model = PrivacyModel()
        func read(_ service: ScriptedPrivacyService, quiet: Bool) async throws -> Bool {
            try await model.refresh(
                core: core,
                network: mainnet(),
                accountId: accountId,
                preferences: TokenPreferences(persisted: nil),
                rpc: service,
                transports: (service, service),
                quiet: quiet
            )
        }
        let finished = try await read(good, quiet: false)
        XCTAssertTrue(finished, "a finished read tells the caller to save the token preferences")
        let settled = model.reading
        guard case .settled = settled else {
            XCTFail("expected a settled reading, got \(settled)")
            return
        }
        let poll = Task<Void, Never> { try? await Task.sleep(for: .seconds(60)) }
        model.settle = poll
        let quietFinished = try await read(failing, quiet: true)
        XCTAssertFalse(quietFinished)
        XCTAssertEqual(model.reading, settled, "a failed quiet read keeps the last reading")
        _ = try await read(failing, quiet: false)
        XCTAssertEqual(model.reading, .failed)
        XCTAssertFalse(poll.isCancelled, "a refresh never stops the settle poll")
        model.reset()
        XCTAssertTrue(poll.isCancelled, "a reset does")
    }

    func testAQuietReReadNeverStrandsARefreshAtLoading() async throws {
        let core = try unlockedCore()
        let accountId = try mainnetAccountId(core)
        let service = ScriptedPrivacyService(script: try script("one-token"))
        let model = PrivacyModel()
        func read(quiet: Bool) async throws {
            try await model.refresh(
                core: core,
                network: mainnet(),
                accountId: accountId,
                preferences: TokenPreferences(persisted: nil),
                rpc: service,
                transports: (service, service),
                quiet: quiet
            )
        }
        let refresh = Task { try await read(quiet: false) }
        while model.reading != .loading { await Task.yield() }
        try await read(quiet: true)
        try await refresh.value
        guard case .settled = model.reading else {
            XCTFail("a quiet re-read discarded the refresh: \(model.reading)")
            return
        }
    }

    func testTheDriverWipesTheStorageABodySharesWithItsStep() {
        let original = Data(repeating: 0x37, count: 96)
        let handedOver = original
        PrivacyDriver.wipe(handedOver)
        XCTAssertTrue(original.allSatisfy { $0 == 0 })
    }

    func testASwitchedScopeForgetsTheReadingBeforeTheNextRead() async throws {
        let service = ScriptedPrivacyService(script: try script("one-token"))
        let model = PrivacyModel()
        let core = try unlockedCore()
        let accountId = try mainnetAccountId(core)
        try await model.refresh(
            core: core,
            network: mainnet(),
            accountId: accountId,
            preferences: TokenPreferences(persisted: nil),
            rpc: service,
            transports: (service, service)
        )
        XCTAssertNotNil(model.state)
        model.retain(network: .mainnet, accountId: accountId)
        XCTAssertNotNil(model.state, "the same scope keeps its reading while it refreshes")
        model.retain(network: .sepolia, accountId: accountId)
        XCTAssertNil(model.state)
        XCTAssertEqual(model.reading, .idle)
    }

    func testThePrivacyTransportRefusesCleartext() async throws {
        let cleartext = try XCTUnwrap(URL(string: "http://example.invalid"))
        do {
            _ = try await URLSessionPrivacyTransport().post(Data(), to: cleartext)
            XCTFail("cleartext accepted")
        } catch {
            XCTAssertEqual(error as? PrivacyTransportFailure, .notHttps)
        }
    }
}
