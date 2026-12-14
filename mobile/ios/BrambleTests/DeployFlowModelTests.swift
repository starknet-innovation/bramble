@testable import Bramble
import BrambleCore
import XCTest

/// Deploy account against the extension's `bindDeploy` over a canned node: the fee is quoted as
/// the screen opens, one Deploy press submits under it, a failed quote is quoted again on the
/// next press without spending anything, an account on chain says so, and the receipt firms up
/// from "Deployment submitted" to "Account deployed" once the chain answers. Settings' "This
/// account" row is what opens it.
@MainActor
final class DeployFlowModelTests: XCTestCase {
    private var unlocked: WalletCore?
    private let node = MockNode()

    private var core: WalletCore {
        get throws { try XCTUnwrap(unlocked) }
    }

    override func setUp() async throws {
        let wallet = try unlockedCore()
        unlocked = wallet
        let id = try ozRecord(wallet, .sepolia).id
        node.pendingHash = { (try? wallet.activity(accountId: id))?.first?.hash }
        node.deployed = false
    }

    override func tearDown() {
        unlocked = nil
    }

    private func model() throws -> DeployFlowModel {
        try DeployFlowModel(core: core, network: sepolia(), account: ozRecord(core, .sepolia), transport: node)
    }

    private func screen(_ state: String) throws -> [String] {
        let copy: [String: Any] = try fixtureValue(transactionFixture(), "copy")
        let screens: [String: Any] = try fixtureValue(copy, "screens")
        let deploy: [String: Any] = try fixtureValue(screens, "deployAccount")
        return try fixtureValue(deploy, state)
    }

    func testTheScreenReadsTheExtensionsWords() throws {
        // Title, network, the Account / Address / Network rows, the note that the first send also
        // deploys (issue 662), the button, the receipt, then the failure's actions.
        let undeployed = try screen("undeployed")
        XCTAssertEqual(undeployed.count, 15)
        XCTAssertEqual(
            [undeployed[0], undeployed[2], undeployed[4], undeployed[6], undeployed[8], undeployed[9]],
            [
                SendCopy.deployTitle, SendCopy.deployAccountRow, SendCopy.deployAddressRow,
                SendCopy.deployNetworkRow, SendCopy.deployNote, SendCopy.deployButton
            ]
        )
        XCTAssertEqual(
            Array(undeployed[10...12]),
            [SendCopy.transactionLabel, SendCopy.viewActivity, SendCopy.back]
        )
        XCTAssertEqual(
            Array(undeployed[13...14]),
            [SendCopy.tryAgain, SendCopy.viewActivity]
        )
        XCTAssertEqual(try screen("deployed")[8], SendCopy.alreadyDeployed)
        XCTAssertEqual(SettingsHubView.deployRow.section, SendCopy.settingsThisAccount)
        XCTAssertEqual(SettingsHubView.deployRow.title, SendCopy.settingsDeployRow)
        XCTAssertEqual(SettingsHubView.deployFlow, .deploy, "This account › Deploy account opens the deploy screen")
    }

    func testTheFeeIsQuotedOnOpenAndOnePressDeploys() async throws {
        let model = try model()
        XCTAssertEqual(model.stage, .estimating)
        XCTAssertEqual(model.status, SendCopy.deployEstimating)
        await model.quote()
        XCTAssertEqual(model.stage, .quoted)
        XCTAssertNotNil(model.fee)
        XCTAssertNil(model.status)
        XCTAssertFalse(node.posts.contains(where: \.write), "quoting sends nothing")

        await model.deploy()
        XCTAssertEqual(node.posts.filter(\.write).map(\.method), ["starknet_addDeployAccountTransaction"])
        XCTAssertEqual(model.hash, try core.activity(accountId: try ozRecord(core, .sepolia).id).first?.hash)
        XCTAssertNotNil(model.explorerURL)
        XCTAssertEqual(model.stage, .confirmed, "the node answers accepted")
        XCTAssertEqual(model.receipt.title, SendCopy.deployConfirmedTitle)
        XCTAssertEqual(model.receipt.message, SendCopy.deployConfirmedBody)
    }

    func testAFailedQuoteIsQuotedAgainBeforeAnythingIsSpent() async throws {
        node.failEstimate = true
        let model = try model()
        await model.quote()
        XCTAssertEqual(model.stage, .estimateFailed)
        XCTAssertEqual(model.status, SendCopy.deployEstimateFailed)
        XCTAssertNil(model.fee)

        // The press with no figure in hand only fetches one, so no fee is spent unseen.
        node.failEstimate = false
        await model.deploy()
        XCTAssertEqual(model.stage, .quoted)
        XCTAssertNotNil(model.fee)
        XCTAssertFalse(node.posts.contains(where: \.write))

        await model.deploy()
        XCTAssertEqual(node.posts.filter(\.write).count, 1)
        XCTAssertEqual(model.stage, .confirmed)
    }

    func testADeployedAccountSaysSo() async throws {
        node.deployed = true
        let model = try model()
        await model.quote()
        XCTAssertEqual(model.stage, .alreadyDeployed)
        XCTAssertNil(model.fee)
        await model.deploy()
        XCTAssertEqual(model.stage, .alreadyDeployed, "Deploy does nothing for an account on chain")
        XCTAssertFalse(node.posts.contains(where: \.write))
    }

    func testTheReceiptSaysSubmittedUntilTheChainAnswers() throws {
        let model = try model()
        XCTAssertEqual(model.receipt.title, SendCopy.deploySubmittedTitle)
        XCTAssertNil(model.receipt.message)
    }

    // MARK: Sponsored deploy (A17)

    private func sponsoredModel(
        _ offer: any SponsoredDeploymentProtocol,
        http: any PortfolioTransport = RecordingHttp(),
        deployed: @escaping () async -> Bool = { true }
    ) throws -> DeployFlowModel {
        try DeployFlowModel(
            core: core,
            network: sepolia(),
            account: ozRecord(core, .sepolia),
            transport: node,
            sponsorship: .init(offer: { _ in offer }, http: http, deployed: deployed)
        )
    }

    /// The real core's offer for the account, with `strk` as its last STRK read.
    private func coreModel(strk: String?, http: RecordingHttp) throws -> DeployFlowModel {
        let wallet = try core
        let offer: (TransferPlan) -> any SponsoredDeploymentProtocol = { plan in
            wallet.deploySponsorship(plan: plan, strkBalance: strk, nowUnixMs: Self.offerClockMs)
        }
        return try DeployFlowModel(
            core: wallet,
            network: sepolia(),
            account: ozRecord(wallet, .sepolia),
            transport: node,
            sponsorship: .init(offer: offer, http: http) { false }
        )
    }

    /// The wall clock the offers are asked at.
    private static let offerClockMs: UInt64 = 1_700_000_000_000

    func testAFundedAccountNeverAsksTheSponsor() async throws {
        let http = RecordingHttp()
        let model = try coreModel(strk: "1000000000000000000000", http: http)
        await model.quote()
        XCTAssertEqual(model.stage, .quoted)
        XCTAssertNil(model.sponsor)
        XCTAssertEqual(model.costLine?.hasPrefix(SendCopy.maximumFeePrefix), true)
        XCTAssertTrue(http.requested.isEmpty, "a funded account never calls the gateway")
    }

    func testAnUnreadBalanceOffersNothing() async throws {
        let http = RecordingHttp()
        let model = try coreModel(strk: nil, http: http)
        await model.quote()
        XCTAssertEqual(model.stage, .quoted)
        XCTAssertTrue(http.requested.isEmpty)
    }

    func testAnEmptyAccountAsksOnlyTheSponsorsRouteAndFallsBackWhenItDoesNotAnswer() async throws {
        let http = RecordingHttp()
        let model = try coreModel(strk: "0", http: http)
        await model.quote()
        XCTAssertEqual(http.requested.count, 1)
        XCTAssertTrue(http.requested.allSatisfy { SponsoredDeployDriving.allowed($0) })
        XCTAssertEqual(model.stage, .quoted, "no answer is no offer: the self-paid fee stands")
        XCTAssertNil(model.sponsor)
    }

    func testTheSponsorsRouteIsTheOnlyPlaceARequestMayGo() {
        XCTAssertTrue(SponsoredDeployDriving.allowed("https://wallet.nodes.starknet.org/api/sponsored-deploy/sepolia"))
        for url in [
            "http://wallet.nodes.starknet.org/api/sponsored-deploy/sepolia",
            "https://wallet.nodes.starknet.org/api/sponsored-shield/sepolia",
            "https://wallet.nodes.starknet.org.evil.example/api/sponsored-deploy/sepolia",
            "https://wallet.nodes.starknet.org/api/sponsored-deploy/../x",
            "https://wallet.nodes.starknet.org/api/sponsored-deploy/sepolia?x=1"
        ] {
            XCTAssertFalse(SponsoredDeployDriving.allowed(url), url)
        }
    }

    func testAnOfferedDeploymentIsTheSponsorsAndNothingIsSigned() async throws {
        let offer = ScriptedOffer([
            .offer(sponsorship: .available, sponsor: "Starknet Foundation"),
            .http(request: ScriptedOffer.request),
            .submitted(transactionHash: "0x123")
        ])
        let model = try sponsoredModel(offer)
        await model.quote()
        XCTAssertEqual(model.sponsor, "Starknet Foundation")
        XCTAssertEqual(model.costLine, "Network fee: paid by the Starknet Foundation")

        await model.deploy()
        XCTAssertEqual(model.hash, "0x123")
        XCTAssertEqual(model.stage, .confirmed, "the account reads deployed")
        XCTAssertFalse(node.posts.contains(where: \.write), "the sponsor broadcasts, not the wallet")
        guard case .confirm = offer.replies.dropFirst().first else {
            XCTFail("Deploy confirms the offer")
            return
        }
        XCTAssertEqual(offer.cancels, 0)
    }

    func testADeclineFallsBackToTheSelfPaidQuote() async throws {
        let offer = ScriptedOffer([
            .offer(sponsorship: .available, sponsor: "Starknet Foundation"),
            .declined
        ])
        let model = try sponsoredModel(offer)
        await model.quote()
        await model.deploy()
        XCTAssertEqual(model.stage, .quoted)
        XCTAssertNil(model.sponsor)
        XCTAssertEqual(model.costLine?.hasPrefix(SendCopy.maximumFeePrefix), true)
        XCTAssertFalse(node.posts.contains(where: \.write))

        await model.deploy()
        XCTAssertEqual(node.posts.filter(\.write).map(\.method), ["starknet_addDeployAccountTransaction"])
    }

    func testALostReplyHoldsTheScreen() async throws {
        let offer = ScriptedOffer([
            .offer(sponsorship: .available, sponsor: "Starknet Foundation"),
            .outcomeUnknown(transactionHash: nil)
        ])
        let model = try sponsoredModel(offer)
        await model.quote()
        await model.deploy()
        XCTAssertEqual(model.stage, .held)
        XCTAssertEqual(model.status, SendCopy.failureDeploymentInProgress)
        XCTAssertNil(model.costLine, "no Cost box while held")
        await model.deploy()
        XCTAssertEqual(model.stage, .held, "nothing to press while held")
        XCTAssertFalse(node.posts.contains(where: \.write))
        model.close()
    }

    func testAnUnknownDeploymentStatusReadsTheCoresSentence() async throws {
        let unknown = "Couldn't confirm whether this account is deployed. Check your connection and try again."
        let offer = ScriptedOffer([
            .offer(sponsorship: .available, sponsor: "Starknet Foundation"),
            .failed(message: unknown)
        ])
        let model = try sponsoredModel(offer)
        await model.quote()
        await model.deploy()
        XCTAssertEqual(model.stage, .failed)
        XCTAssertEqual(model.status, unknown)
    }

    func testAHeldAttemptOffersNoDeploy() async throws {
        let model = try sponsoredModel(ScriptedOffer([.offer(sponsorship: .held, sponsor: "Starknet Foundation")]))
        await model.quote()
        XCTAssertEqual(model.stage, .held)
        XCTAssertNil(model.fee)
        model.close()
    }

    func testLeavingDuringASponsoredSubmissionDoesNotCancelIt() async throws {
        let offer = ScriptedOffer([
            .offer(sponsorship: .available, sponsor: "Starknet Foundation"),
            .http(request: ScriptedOffer.request),
            .submitted(transactionHash: "0x123")
        ])
        let http = RecordingHttp()
        let model = try sponsoredModel(offer, http: http)
        await model.quote()
        let sent = expectation(description: "the relay request is out")
        http.hold { sent.fulfill() }
        let press = Task { await model.deploy() }
        await fulfillment(of: [sent], timeout: 5)
        model.close()
        XCTAssertEqual(offer.cancels, 0, "leaving must not cancel a submission in flight")
        http.release()
        await press.value
        XCTAssertEqual(offer.cancels, 0)
        XCTAssertEqual(offer.replies.count, 3, "the submission ran to the core's answer")
    }
}

/// A sponsored offer that answers each `advance` from a script and counts cancels.
final class ScriptedOffer: SponsoredDeploymentProtocol, @unchecked Sendable {
    /// The bounds of the scripted relay request.
    private static let maxBodyBytes: UInt64 = 1_024
    private static let deadlineMs: UInt64 = 1_000
    static let request = HttpRequest(
        method: .post,
        url: SponsoredDeployDriving.route + "sepolia",
        headers: [],
        body: "{}",
        maxBodyBytes: maxBodyBytes,
        deadlineMs: deadlineMs
    )
    private var steps: [SponsoredDeployStep]
    private(set) var replies: [SponsoredDeployReply] = []
    private(set) var cancels = 0

    init(_ steps: [SponsoredDeployStep]) { self.steps = steps }

    func advance(reply: SponsoredDeployReply) -> SponsoredDeployStep {
        replies.append(reply)
        return steps.isEmpty ? .failed(message: "unexpected reply") : steps.removeFirst()
    }

    func cancel() { cancels += 1 }
}

/// Records the sponsor's requests and answers none; `hold` parks the next one until `release`.
final class RecordingHttp: PortfolioTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var urls: [String] = []
    private var parked: (() -> Void)?
    private var gate: CheckedContinuation<Void, Never>?

    var requested: [String] { lock.withLock { urls } }

    func hold(_ entered: @escaping () -> Void) { lock.withLock { parked = entered } }

    func release() { lock.withLock { gate }?.resume() }

    func perform(_ request: HttpRequest) async -> HttpOutcome {
        let entered = lock.withLock {
            urls.append(request.url)
            defer { parked = nil }
            return parked
        }
        if let entered {
            await withCheckedContinuation { continuation in
                lock.withLock { gate = continuation }
                entered()
            }
        }
        return .unanswered
    }
}
