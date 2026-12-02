@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// The STRK20 proof host: what it relays, where it refuses to send, and a real registration
/// prepared against the offline fixture through to the send plan's review.
final class Strk20ProofDriverTests: XCTestCase {
    private let gateway = "https://wallet.nodes.starknet.org/api/strk20/"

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

    func testTheDebugSwitchTurnsOnRegistrationAndShieldOnly() {
        let core = privacyCapabilities()
        XCTAssertEqual(PrivacyWrites.capabilities(arguments: []), core)
        let granted = PrivacyWrites.capabilities(arguments: [PrivacyWrites.argument])
        XCTAssertTrue(granted.canRegister)
        XCTAssertTrue(granted.canShield)
        XCTAssertEqual(granted.canSendPrivately, core.canSendPrivately)
        XCTAssertEqual(granted.canUnshield, core.canUnshield)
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

    func testTheSponsorIsNeverAskedAndItsBodyIsWiped() async throws {
        let body = Data("{\"caller\":\"0x1\"}".utf8)
        let session = ScriptedProofSession(
            post: "https://wallet.nodes.starknet.org/api/strk20/paymaster", body: body, purpose: .sponsorQuote
        )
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
        XCTAssertEqual(recorder.posts, 0, "the sponsor is never asked")
        guard case .transportFailure = session.replies.last else {
            XCTFail("expected a transport failure, got \(String(describing: session.replies.last))")
            return
        }
        XCTAssertTrue(body.allSatisfy { $0 == 0 })
    }

    func testARegistrationIsPreparedOfflineAndQuotedOnTheSameNode() async throws {
        let core = try unlockedCore()
        let account = try mainnetAccountId(core)
        let fixture = FixturePrivacyTransport(scenario: "unregistered")
        let endpoint = try RpcEndpoint(network: mainnet(), transport: fixture)
        let driver = Strk20ProofDriver(endpoint: endpoint, network: .mainnet, privacy: fixture)
        let session = try core.prepareStrk20Registration(accountId: account)
        let writes = FixturePrivacyTransport.writes.value
        guard case let .review(plan) = try await driver.prepare(session) else {
            XCTFail("a registration ends at the send plan's review")
            return
        }
        let send = SendDriver(plan: plan, endpoint: endpoint)
        let step = try await send.run(from: .start)
        XCTAssertEqual(step, .review)
        XCTAssertNotNil(plan.currentReview()?.fee)
        XCTAssertEqual(FixturePrivacyTransport.writes.value, writes)
        plan.cancel()
    }

    func testAnAccountAlreadyRegisteredIsRefusedBeforeProving() async throws {
        let core = try unlockedCore()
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

    func answerSponsorQuote(reply _: PrivacyReply, unixMs _: UInt64) throws -> Strk20ProofStep {
        XCTFail("the host never answers a sponsor quote")
        throw Strk20ProofError.Refused
    }

    func cancel() { cancelled = true }

    func progress() -> Strk20Progress? { nil }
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
