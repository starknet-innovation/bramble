@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// The STRK20 proof host: what it relays, where it refuses to send, and a real registration
/// prepared against the offline fixture through to the send plan's review.
final class Strk20ProofDriverTests: XCTestCase {
    private let gateway = "https://wallet.nodes.starknet.org/api/strk20/"
    private let sponsor = "https://wallet.nodes.starknet.org/api/sponsored-shield/mainnet"
    private static let wallClock: UInt64 = 1_700_000_000_000
    private static let statusOK = 200

    func testTheGatewayIsTheDiscoveryUrlsDirectory() {
        XCTAssertEqual(Strk20ProofDriver.gateway("https://wallet.nodes.starknet.org/api/strk20/discovery"), gateway)
        XCTAssertEqual(privacyDiscoveryUrl(network: .mainnet).flatMap(Strk20ProofDriver.gateway), gateway)
        XCTAssertNil(Strk20ProofDriver.gateway("http://wallet.nodes.starknet.org/api/strk20/discovery"))
    }

    func testOnlyTheBundledGatewayMayReceiveAProofBody() throws {
        let allowed = ["prover", "discovery/v1/sync/outgoing_state", "paymaster"]
        for path in allowed {
            XCTAssertTrue(Strk20ProofDriver.allowed(try XCTUnwrap(URL(string: gateway + path)), gateway: gateway), path)
        }
        let refused = [
            "https://wallet.nodes.starknet.org/api/strk20-evil/prover",
            "https://wallet.nodes.starknet.org.evil.example/api/strk20/prover",
            "http://wallet.nodes.starknet.org/api/strk20/prover",
            "https://user@wallet.nodes.starknet.org/api/strk20/prover",
            "https://wallet.nodes.starknet.org/api/strk20/prover?to=elsewhere",
            "https://wallet.nodes.starknet.org/api/strk20/../rpc"
        ]
        for text in refused {
            XCTAssertFalse(Strk20ProofDriver.allowed(try XCTUnwrap(URL(string: text)), gateway: gateway), text)
        }
        XCTAssertFalse(Strk20ProofDriver.allowed(try XCTUnwrap(URL(string: gateway + "prover")), gateway: nil))
    }

    /// The switch turns every write on in the core itself, so the core's write entries agree with
    /// the screens; without it the core keeps what it ships.
    func testTheDebugSwitchTurnsOnEveryWriteInTheCore() throws {
        func core() throws -> WalletCore {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            return try WalletCore(dataDir: dir.path, clock: DeviceClock())
        }
        let plain = try core()
        try PrivacyWrites.apply(to: plain, arguments: [])
        XCTAssertEqual(plain.strk20Capabilities(), privacyCapabilities())
        let switched = try core()
        try PrivacyWrites.apply(to: switched, arguments: [PrivacyWrites.argument])
        XCTAssertEqual(switched.strk20Capabilities(), PrivacyWrites.all)
    }

    func testAPostOutsideTheGatewayIsNeverSentAndItsBodyIsWiped() async throws {
        let body = Data("{\"viewing_key\":\"0x1\"}".utf8)
        let session = ScriptedProofSession(post: "https://evil.example/prover", body: body)
        let recorder = RecordingPrivacyTransport()
        let driver = try Strk20ProofDriver(
            endpoint: RpcEndpoint(network: mainnet(), transport: recorder),
            network: .mainnet,
            privacy: recorder
        )
        do {
            _ = try await driver.prepare(session)
            XCTFail("the scripted session refuses after one reply")
        } catch {
            XCTAssertTrue(session.cancelled)
        }
        XCTAssertEqual(recorder.posts, 0)
        guard case .transportFailure = session.replies.last else {
            XCTFail("expected a transport failure, got \(String(describing: session.replies.last))")
            return
        }
        XCTAssertTrue(body.allSatisfy { $0 == 0 }, "the body the step handed over is zeroed")
    }

    func testTheSponsorIsAskedOnTheGatewayHostWithTheWallClock() async throws {
        let body = Data("{\"caller\":\"0x1\"}".utf8)
        let session = ScriptedProofSession(post: sponsor, body: body, purpose: .sponsorQuote)
        let recorder = RecordingPrivacyTransport()
        let driver = try Strk20ProofDriver(
            endpoint: RpcEndpoint(network: mainnet(), transport: recorder),
            network: .mainnet,
            privacy: recorder
        ) { Self.wallClock }
        do {
            _ = try await driver.prepare(session)
            XCTFail("the scripted session refuses after one reply")
        } catch {
            XCTAssertTrue(session.cancelled)
        }
        XCTAssertEqual(recorder.posts, 2, "the sponsor once, then the prover")
        XCTAssertEqual(session.quotes, 1, "only the quote's answer goes through answerSponsorQuote")
        XCTAssertEqual(session.quotedAt, Self.wallClock, "the quote's answer carries the wall clock")
        guard case .http = session.replies.last else {
            XCTFail("expected the sponsor's answer, got \(String(describing: session.replies.last))")
            return
        }
        XCTAssertTrue(body.allSatisfy { $0 == 0 })
    }

    func testTheSponsorRouteStaysOnTheGatewayHost() throws {
        XCTAssertTrue(Strk20ProofDriver.sponsorAllowed(try XCTUnwrap(URL(string: sponsor)), gateway: gateway))
        let refused = [
            "https://wallet.nodes.starknet.org.evil.example/api/sponsored-shield/mainnet",
            "https://evil.example/api/sponsored-shield/mainnet",
            "https://wallet.nodes.starknet.org/api/strk20/prover",
            "http://wallet.nodes.starknet.org/api/sponsored-shield/mainnet",
            "https://user@wallet.nodes.starknet.org/api/sponsored-shield/mainnet",
            "https://wallet.nodes.starknet.org:8443/api/sponsored-shield/mainnet",
            "https://wallet.nodes.starknet.org/api/sponsored-shield/mainnet?to=elsewhere",
            "https://wallet.nodes.starknet.org/api/sponsored-shield/../../rpc"
        ]
        for text in refused {
            XCTAssertFalse(Strk20ProofDriver.sponsorAllowed(try XCTUnwrap(URL(string: text)), gateway: gateway), text)
        }
        XCTAssertFalse(Strk20ProofDriver.sponsorAllowed(try XCTUnwrap(URL(string: sponsor)), gateway: nil))
    }

    func testASponsoredShieldRelaysItsChecksThenPostsTheWriteOnce() async throws {
        let plan = ScriptedSponsoredPlan(execute: sponsor)
        let recorder = RecordingPrivacyTransport()
        let driver = try Strk20ProofDriver(
            endpoint: RpcEndpoint(network: mainnet(), transport: recorder), network: .mainnet, privacy: recorder
        )
        let end = try await driver.sponsored(plan, from: plan.advance(reply: .confirm))
        guard case .submitted(transactionHash: "0x777") = end else {
            XCTFail("expected the relay's hash, got \(end)")
            return
        }
        XCTAssertEqual(recorder.posts, 1, "the write is posted once")
        XCTAssertEqual(plan.replies, [
            .confirm,
            .transportFailure(id: ScriptedSponsoredPlan.checkId),
            .http(id: ScriptedSponsoredPlan.executeId, status: UInt16(Self.statusOK), body: Data())
        ])
        XCTAssertFalse(plan.cancelled)
    }

    func testASponsoredWriteOffTheGatewayHostIsNeverSent() async throws {
        let plan = ScriptedSponsoredPlan(execute: "https://evil.example/api/sponsored-shield/mainnet")
        let recorder = RecordingPrivacyTransport()
        let driver = try Strk20ProofDriver(
            endpoint: RpcEndpoint(network: mainnet(), transport: recorder), network: .mainnet, privacy: recorder
        )
        let end = try await driver.sponsored(plan, from: plan.advance(reply: .confirm))
        guard case .outcomeUnknown = end else {
            XCTFail("expected an unknown outcome, got \(end)")
            return
        }
        XCTAssertEqual(recorder.posts, 0)
        XCTAssertEqual(plan.replies.last, .transportFailure(id: ScriptedSponsoredPlan.executeId))
    }

    func testAThrowAfterTheSponsoredWriteIsAnUnknownOutcome() async throws {
        let plan = ScriptedSponsoredPlan(execute: sponsor, failing: 3)
        let recorder = RecordingPrivacyTransport()
        let driver = try Strk20ProofDriver(
            endpoint: RpcEndpoint(network: mainnet(), transport: recorder), network: .mainnet, privacy: recorder
        )
        let end = try await driver.sponsored(plan, from: plan.advance(reply: .confirm))
        guard case .outcomeUnknown = end else {
            XCTFail("expected an unknown outcome, got \(end)")
            return
        }
        XCTAssertEqual(recorder.posts, 1)
        XCTAssertTrue(plan.cancelled)
    }

    func testAThrowBeforeTheSponsoredWriteStaysARefusal() async throws {
        let plan = ScriptedSponsoredPlan(execute: sponsor, failing: 2)
        let recorder = RecordingPrivacyTransport()
        let driver = try Strk20ProofDriver(
            endpoint: RpcEndpoint(network: mainnet(), transport: recorder), network: .mainnet, privacy: recorder
        )
        do {
            _ = try await driver.sponsored(plan, from: plan.advance(reply: .confirm))
            XCTFail("expected the core's refusal")
        } catch {
            XCTAssertEqual(recorder.posts, 0)
            XCTAssertTrue(plan.cancelled)
        }
    }

    func testARegistrationIsPreparedOfflineAndQuotedOnTheSameNode() async throws {
        let core = try unlockedCore()
        try core.debugSetPrivacyCapabilities(capabilities: PrivacyWrites.all)
        let account = try mainnetAccountId(core)
        let fixture = FixturePrivacyTransport(scenario: "unregistered")
        let endpoint = try RpcEndpoint(network: mainnet(), transport: fixture)
        let driver = Strk20ProofDriver(endpoint: endpoint, network: .mainnet, privacy: fixture)
        let session = try core.prepareStrk20Registration(accountId: account)
        let writes = FixturePrivacyTransport.writes.value
        guard case let .review(plan, poolFeeFri) = try await driver.prepare(session) else {
            XCTFail("a registration ends at the send plan's review")
            return
        }
        // The fixture pool's registration fee, shown on the activation review (wallet-core v0.15.0).
        let poolFee = await MainActor.run { Strk20Activation.strk(fri: poolFeeFri) }
        XCTAssertEqual(poolFee, "6 STRK")
        let send = SendDriver(plan: plan, endpoint: endpoint)
        let step = try await send.run(from: .start)
        XCTAssertEqual(step, .review)
        XCTAssertNotNil(plan.currentReview()?.fee)
        XCTAssertEqual(FixturePrivacyTransport.writes.value, writes)
        plan.cancel()
    }

    func testAnAccountAlreadyRegisteredIsRefusedBeforeProving() async throws {
        let core = try unlockedCore()
        try core.debugSetPrivacyCapabilities(capabilities: PrivacyWrites.all)
        let fixture = FixturePrivacyTransport(scenario: "registered")
        let driver = try Strk20ProofDriver(
            endpoint: RpcEndpoint(network: mainnet(), transport: fixture),
            network: .mainnet,
            privacy: fixture
        )
        let session = try core.prepareStrk20Registration(accountId: mainnetAccountId(core))
        do {
            _ = try await driver.prepare(session)
            XCTFail("a registered account cannot register again")
        } catch let error as Strk20ProofError {
            XCTAssertEqual(error, .AlreadyRegistered)
        }
    }
}

/// A session that asks for one `Post`, records the reply, then refuses.
private final class ScriptedProofSession: Strk20ProofSessionProtocol, @unchecked Sendable {
    private static let maxBytes: UInt64 = 1_024
    private let url: String
    private let body: Data
    private let purpose: Strk20ProofPurpose
    private(set) var replies: [PrivacyReply] = []
    private(set) var cancelled = false
    private(set) var quotedAt: UInt64?
    private(set) var quotes = 0
    private static let prover = "https://wallet.nodes.starknet.org/api/strk20/prover"
    private static let proverId: UInt64 = 2

    init(post url: String, body: Data, purpose: Strk20ProofPurpose = .prove) {
        self.url = url
        self.body = body
        self.purpose = purpose
    }

    func advance(reply: PrivacyReply) throws -> Strk20ProofStep {
        replies.append(reply)
        if replies.count == 1 {
            return .post(
                id: 1, url: url, body: body, purpose: purpose, deadlineMs: UInt64.max, maxResponseBytes: Self.maxBytes
            )
        }
        throw Strk20ProofError.ServiceUnavailable
    }

    /// After a sponsor quote, one more `Post` (to the prover) whose reply must come back through
    /// `advance`; a second call (a stuck quote flag) throws rather than loop forever.
    func answerSponsorQuote(reply: PrivacyReply, unixMs: UInt64) throws -> Strk20ProofStep {
        guard quotes == 0 else { throw Strk20ProofError.ServiceUnavailable }
        quotes += 1
        quotedAt = unixMs
        replies.append(reply)
        return .post(
            id: Self.proverId,
            url: Self.prover,
            body: Data(),
            purpose: .prove,
            deadlineMs: .max,
            maxResponseBytes: Self.maxBytes
        )
    }

    func cancel() { cancelled = true }

    func progress() -> Strk20Progress? { nil }
}

/// A confirmed sponsored plan: one check read, one execute, then the relay's hash (or, when the
/// execute was never answered, an unknown outcome).
private final class ScriptedSponsoredPlan: Strk20SponsoredShieldPlanProtocol, @unchecked Sendable {
    private let url: String
    /// The reply count at which the core refuses instead of answering (nil: never).
    private let failing: Int?
    private(set) var replies: [Strk20SponsoredShieldReply] = []
    private(set) var cancelled = false

    init(execute url: String, failing: Int? = nil) {
        self.url = url
        self.failing = failing
    }

    static let checkId: UInt64 = 7
    static let executeId: UInt64 = 8
    /// The reply count (Confirm, then the check's answer) after which the write is due.
    private static let executeAt = 2
    private static let maxBytes: UInt64 = 1_024

    func advance(reply: Strk20SponsoredShieldReply) throws -> Strk20SponsoredShieldStep {
        replies.append(reply)
        if replies.count == failing { throw Strk20ProofError.Refused }
        switch replies.count {
        case 1:
            return .check(step: .rpc(
                id: Self.checkId, body: "{}", purpose: .poolFee, deadlineMs: .max, maxResponseBytes: Self.maxBytes
            ))

        case Self.executeAt:
            return .execute(
                id: Self.executeId, url: url, body: Data("{}".utf8), deadlineMs: .max, maxResponseBytes: Self.maxBytes
            )

        default:
            break
        }
        if case .http = reply { return .submitted(transactionHash: "0x777") }
        return .outcomeUnknown
    }

    func cancel() { cancelled = true }

    func review() -> Strk20SponsoredShieldReview {
        Strk20SponsoredShieldReview(
            amount: "1",
            tokenSymbol: "STRK",
            recipient: "0x1",
            activates: false,
            sponsor: "Sponsor",
            poolFeeFri: "1",
            estimatedNetworkFeeFri: nil,
            authorizedCaller: "0x2",
            authorizationStartsAt: 0,
            authorizationExpiresAt: 1
        )
    }
}

/// Counts what reaches the network.
private final class RecordingPrivacyTransport: PrivacyTransport, RpcTransport, @unchecked Sendable {
    private static let statusOK = 200
    private let lock = NSLock()
    private var count = 0

    var posts: Int { lock.withLock { count } }

    func post(_: Data, to _: URL) -> (status: Int, body: Data) {
        lock.withLock { count += 1 }
        return (Self.statusOK, Data())
    }

    func post(_: String, to _: URL, write _: Bool) throws -> String {
        throw URLError(.notConnectedToInternet)
    }
}
