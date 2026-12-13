@testable import Bramble
import BrambleCore
import XCTest

/// The recovery action's model over the real unlocked core: the published phrase's Ready account
/// (as `account_recovery_plan_parity.rs`'s export test restores it) reviews a guardian removal
/// against the extension's recorded node (`extension-account-recovery.jsonl`), arming with the
/// extension's maximum fee; the other family's step is refused before any plan; and the armed
/// confirmation disarms itself, closing the plan. Nothing is ever broadcast.
@MainActor
final class RecoveryFlowModelTests: XCTestCase {
    /// Answers each request with the reply the extension's node gave the same method and entry
    /// point, at the same block when one was named; the chain is Sepolia. Refuses (and counts)
    /// writes; answers `failing` with a node error.
    private final class RecordedNode: RpcTransport, @unchecked Sendable {
        private let requests: [[String: Any]]
        private let failing: String?
        private let gate: (() -> Void)?
        private let lock = NSLock()
        private var writeCount = 0

        /// The writes the plan attempted.
        var writes: Int { lock.withLock { writeCount } }

        /// `gate` runs before each request is answered, off the main actor.
        init(_ requests: [[String: Any]], failing: String? = nil, gate: (() -> Void)? = nil) {
            self.requests = requests
            self.failing = failing
            self.gate = gate
        }

        func post(_ body: String, to _: URL, write: Bool) throws -> String {
            gate?()
            if write {
                lock.withLock { writeCount += 1 }
                throw RpcTransportFailure.unreachable
            }
            let request = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
            let method = request["method"] as? String
            let params = request["params"] as? [String: Any]
            let id = request["id"] ?? 0
            if method == "starknet_chainId" {
                return try Self.text(["jsonrpc": "2.0", "id": id, "result": "0x534e5f5345504f4c4941"])
            }
            if method == failing {
                let error: [String: Any] = ["code": 41, "message": "Transaction execution error"]
                return try Self.text(["jsonrpc": "2.0", "id": id, "error": error])
            }
            let same = requests.filter { exchange in
                exchange["method"] as? String == method && Self.selector(exchange["params"]) == Self.selector(params)
            }
            let block = params?["block_id"].map { "\($0)" }
            let exchange = try XCTUnwrap(
                same.first { ($0["params"] as? [String: Any])?["block_id"].map { "\($0)" } == block } ?? same.first,
                "the extension made no \(method ?? "") \(Self.selector(params) ?? "")"
            )
            var reply = try XCTUnwrap(exchange["reply"] as? [String: Any])
            reply["jsonrpc"] = "2.0"
            reply["id"] = id
            return try Self.text(reply)
        }

        /// The entry point a `starknet_call` names, without leading zeros.
        private static func selector(_ params: Any?) -> String? {
            guard let selector = ((params as? [String: Any])?["request"] as? [String: Any])?["entry_point_selector"]
                as? String else { return nil }
            let digits = selector.lowercased().dropFirst(2).drop { $0 == "0" }
            return "0x" + digits
        }

        private static func text(_ object: [String: Any]) throws -> String {
            try XCTUnwrap(String(bytes: JSONSerialization.data(withJSONObject: object), encoding: .utf8))
        }
    }

    private var wallet: (core: WalletCore, record: AccountRecord)?

    override func setUp() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let core = try WalletCore(dataDir: dir.path, clock: DeviceClock())
        try core.importWallet(password: testPassword, phrase: publicPhrase)
        let selection = RecoverySelection(family: .argent, accountIndex: 0, classHash: nil, ladder: .account)
        let record = try XCTUnwrap(try core.restoreRecoveredAccounts(network: .sepolia, selections: [selection]).first)
        wallet = (core, record)
    }

    override func tearDown() {
        wallet = nil
    }

    private func recordedCase(_ name: String) throws -> [String: Any] {
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "extension-account-recovery", withExtension: "jsonl")
        )
        let lines = try String(contentsOf: url, encoding: .utf8).split(separator: "\n")
        for line in lines {
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any])
            if object["block"] as? String == "argentReview", object["name"] as? String == name { return object }
        }
        throw XCTSkip("no recorded case \(name)")
    }

    private func model(
        _ step: RecoveryStep,
        case name: String,
        node: RecordedNode? = nil,
        ttl: Duration = RecoveryFlowModel.confirmTTL,
        track: @escaping (TransferPlan) -> Void = { _ in /* Untracked. */ }
    ) throws -> RecoveryFlowModel {
        let opened = try XCTUnwrap(wallet)
        let requests: [[String: Any]] = try fixtureValue(recordedCase(name), "requests")
        return try RecoveryFlowModel(
            core: opened.core,
            network: sepolia(),
            account: opened.record,
            step: step,
            transport: node ?? RecordedNode(requests),
            ttl: ttl,
            track: track
        )
    }

    func testAStartReviewArmsWithTheExtensionsMaximumFee() async throws {
        let recorded = try recordedCase("starting replaces a pending owner escape")
        XCTAssertEqual(wallet?.record.address, (recorded["account"] as? [String: Any])?["address"] as? String)
        let flow = try model(.guardianStart, case: "starting replaces a pending owner escape")
        let failure = await flow.review()
        XCTAssertNil(failure)
        guard case let .armed(review) = flow.stage else {
            XCTFail("not armed: \(flow.stage)")
            return
        }
        let response: [String: Any] = try fixtureValue(recorded, "response")
        let fee: [String: Any] = try fixtureValue(response, "fee")
        XCTAssertEqual(review.step, .guardianStart)
        XCTAssertEqual(review.maxFee, fee["overallFee"] as? String)
        XCTAssertEqual(review.readyAt, (response["readyAt"] as? NSNumber)?.uint64Value)
        XCTAssertEqual(review.expiresAt, (response["expiresAt"] as? NSNumber)?.uint64Value)
        XCTAssertEqual(review.replaces, .ownerEscape)
        flow.cancel()
        XCTAssertEqual(flow.stage, .idle)
    }

    func testAStartWithNothingPendingArmsWithoutAWarning() async throws {
        let flow = try model(.guardianStart, case: "no escape: start")
        let failure = await flow.review()
        XCTAssertNil(failure)
        guard case let .armed(review) = flow.stage else {
            XCTFail("not armed: \(flow.stage)")
            return
        }
        XCTAssertNil(review.replaces)
        XCTAssertNil(RecoveryConfirmCopy.make(review: review).warning)
        flow.cancel()
    }

    func testARefusedReviewShowsTheExtensionsSentenceAndArmsNothing() async throws {
        let name = "a backup guardian"
        var plans: [TransferPlan] = []
        let flow = try model(.guardianStart, case: name) { plans.append($0) }
        let failure = await flow.review()
        XCTAssertEqual(failure, try fixtureValue(recordedCase(name), "thrown") as String)
        XCTAssertEqual(flow.stage, .idle)
        let plan = try XCTUnwrap(plans.first)
        XCTAssertThrowsError(try plan.advance(reply: .confirm), "the plan is closed")
    }

    func testATwoFactorRemovalOnAReadyAccountIsRefusedBeforeAnyPlan() async throws {
        let opened = try XCTUnwrap(wallet)
        // The core's refusal and its sentence. The model maps the same error, but this bundle links
        // its own copy of the static BrambleCore module, so the error the test's core throws is not
        // the app copy's `SendError` and the model falls back to its generic toast here; in the app
        // there is one copy.
        XCTAssertThrowsError(try opened.core.prepareRecovery(accountId: opened.record.id, step: .twoFactor)) { error in
            guard case let SendError.RecoveryRefused(reason) = error else { return XCTFail("\(error)") }
            XCTAssertEqual(
                recoveryRefusalMessage(reason: reason),
                "Account recovery is only available for Braavos accounts"
            )
        }
        var plans: [TransferPlan] = []
        let flow = try model(.twoFactor, case: "no escape: start") { plans.append($0) }
        let failure = await flow.review()
        XCTAssertNotNil(failure)
        XCTAssertEqual(flow.stage, .idle)
        XCTAssertTrue(plans.isEmpty, "no plan was opened")
    }

    func testTheArmedConfirmationDisarmsAndClosesThePlan() async throws {
        var plans: [TransferPlan] = []
        let flow = try model(.guardianStart, case: "no escape: start", ttl: .milliseconds(50)) { plans.append($0) }
        let failure = await flow.review()
        XCTAssertNil(failure)
        guard case .armed = flow.stage else {
            XCTFail("not armed: \(flow.stage)")
            return
        }
        for _ in 0..<100 where flow.stage != .idle {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(flow.stage, .idle)
        let confirmed = await flow.confirm()
        XCTAssertNil(confirmed, "nothing is armed")
        let plan = try XCTUnwrap(plans.first)
        XCTAssertThrowsError(try plan.advance(reply: .confirm), "the plan is closed")
    }

    func testConfirmPostsOnceAndReportsTheFailedWrite() async throws {
        let requests: [[String: Any]] = try fixtureValue(recordedCase("no escape: start"), "requests")
        let node = RecordedNode(requests)
        var plans: [TransferPlan] = []
        let flow = try model(.guardianStart, case: "no escape: start", node: node) { plans.append($0) }
        let failure = await flow.review()
        XCTAssertNil(failure)
        let confirmed = await flow.confirm()
        let outcome = try XCTUnwrap(confirmed)
        XCTAssertFalse(outcome.succeeded)
        XCTAssertNotEqual(outcome.message, RecoveryCopy.removalStarted)
        XCTAssertEqual(node.writes, 1, "one write attempt, never retried")
        XCTAssertEqual(flow.stage, .idle)
        let plan = try XCTUnwrap(plans.first)
        XCTAssertThrowsError(try plan.advance(reply: .confirm), "the plan is closed")
        let again = await flow.confirm()
        XCTAssertNil(again, "the confirmation is spent")
        XCTAssertEqual(node.writes, 1)
    }

    func testANodeErrorAtReviewShowsTheNodesWords() async throws {
        let requests: [[String: Any]] = try fixtureValue(recordedCase("no escape: start"), "requests")
        let node = RecordedNode(requests, failing: "starknet_estimateFee")
        let flow = try model(.guardianStart, case: "no escape: start", node: node)
        let reviewed = await flow.review()
        let failure = try XCTUnwrap(reviewed)
        XCTAssertNotEqual(failure, RecoveryCopy.reviewFailed)
        XCTAssertTrue(failure.hasPrefix(SendCopy.failurePrefix), failure)
        XCTAssertEqual(flow.stage, .idle)
    }

    func testAChangeDropsAnArmedConfirmationAndClosesThePlan() async throws {
        var plans: [TransferPlan] = []
        let flow = try model(.guardianStart, case: "no escape: start") { plans.append($0) }
        let failure = await flow.review()
        XCTAssertNil(failure)
        var held: RecoveryFlowModel? = flow
        RecoveryNoticeView.drop(&held)
        XCTAssertNil(held)
        XCTAssertEqual(flow.stage, .idle)
        let plan = try XCTUnwrap(plans.first)
        XCTAssertThrowsError(try plan.advance(reply: .confirm), "the plan is closed")
    }

    func testADropWhileTheReviewIsInFlightArmsNothingAndShowsNothing() async throws {
        let requests: [[String: Any]] = try fixtureValue(recordedCase("no escape: start"), "requests")
        let entered = DispatchSemaphore(value: 0)
        let released = DispatchSemaphore(value: 0)
        let node = RecordedNode(requests) {
            entered.signal()
            released.wait()
            released.signal()
        }
        var plans: [TransferPlan] = []
        let flow = try model(.guardianStart, case: "no escape: start", node: node) { plans.append($0) }
        let review = Task { await flow.review() }
        // The review is waiting on the node: a lock, or an account, network or verdict change.
        while !Self.taken(entered) {
            try await Task.sleep(for: .milliseconds(20))
        }
        var held: RecoveryFlowModel? = flow
        RecoveryNoticeView.drop(&held)
        released.signal()
        let failure = await review.value
        XCTAssertNil(failure, "a dropped review shows no toast")
        XCTAssertEqual(flow.stage, .idle)
        let plan = try XCTUnwrap(plans.first)
        XCTAssertThrowsError(try plan.advance(reply: .confirm), "the plan is closed")
    }

    /// Whether `semaphore` was signalled, without waiting (kept synchronous for async callers).
    nonisolated private static func taken(_ semaphore: DispatchSemaphore) -> Bool {
        semaphore.wait(timeout: .now()) == .success
    }
}
