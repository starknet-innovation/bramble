import BrambleCore
import Foundation
import Observation

/// The standalone Deploy account flow (`bindDeploy` in `shell-bindings.ts`): the fee is quoted as
/// soon as the screen opens, so Deploy is a decision made with the number in view; one press then
/// submits under that quote. A quote that cannot be fetched does not strand the screen: Deploy
/// quotes again, and a press that had no figure in hand only shows the new one, so no fee is
/// spent that was never on screen. The receipt says "Deployment submitted" until the chain
/// confirms, then "Account deployed". The core's plan does the work, exactly as for a send.
///
/// The account's own screen also asks the core once per visit, after the fee, whether the sponsor
/// pays (`deploySponsorship`, mobile/docs/gasless.md): then the Cost box names the sponsor and
/// Deploy takes the sponsored route; a decline falls back to the self-paid quote on screen. While
/// an earlier sponsored attempt may still land (`held`), the screen only says it is deploying and
/// re-checks every 5 s.
@MainActor
@Observable
final class DeployFlowModel {
    enum Stage: Equatable {
        /// Quoting the deployment fee (on open, or on a press after a failed quote).
        case estimating
        /// The fee is on screen; Deploy submits under it.
        case quoted
        /// No quote could be had; Deploy quotes again.
        case estimateFailed
        case alreadyDeployed
        case submitting
        /// Broadcast, not confirmed yet.
        case submitted
        /// The chain accepted (or pre-confirmed) the deployment.
        case confirmed
        case failed
        /// An earlier sponsored attempt may still land: no Deploy, no Cost box, re-checked.
        case held
    }

    /// The sponsored route, offered only on the account's own Deploy screen.
    struct Sponsorship {
        /// The core's offer for a reviewed, unconfirmed plan (`deploySponsorship`).
        let offer: (TransferPlan) -> any SponsoredDeploymentProtocol
        /// Moves the sponsor's requests; the core judges every answer.
        var http: any PortfolioTransport = BoundedHttp.shared
        /// Re-reads the account's deployment; true once it is on chain.
        let deployed: () async -> Bool
    }

    /// Seconds between re-checks while held, and between deployment reads after a sponsored submit.
    private static let recheckSeconds = 5
    /// Deployment reads after a sponsored submit before the receipt stays "submitted".
    private static let deployedReads = 36
    /// The core's machine text for an account the chain already shows deployed.
    private static let alreadyDeployedMessage = "account already deployed"

    private(set) var stage: Stage = .estimating
    private(set) var fee: FeeAmount?
    private(set) var hash: String?
    private(set) var explorerURL: URL?
    private(set) var failureMessage: String?
    /// Who pays when the sponsor offered this deployment; nil when the fee is the person's.
    private(set) var sponsor: String?

    private let network: NetworkInfo
    /// The account the plan is built for, and shown as the Ledger's signer.
    private let account: AccountRecord
    private let transport: RpcTransport
    private let track: (TransferPlan) -> Void
    /// Opens a new plan for each quote: the account's own deployment unless the caller deploys
    /// something else for it (a saved multisig, `prepareMultisigDeployment`).
    private let prepare: () throws -> TransferPlan
    private var driver: SendDriver?
    private let sponsorship: Sponsorship?
    /// Asked once per visit.
    private var asked = false
    /// The available offer, waiting for Deploy.
    private var offer: (any SponsoredDeploymentProtocol)?
    /// A sponsored submission is out; leaving must not cancel it.
    private var submittingSponsored = false
    private var closed = false

    init(
        core: WalletCore,
        network: NetworkInfo,
        account: AccountRecord,
        transport: RpcTransport,
        track: @escaping (TransferPlan) -> Void = { _ in /* Nothing tracks the plan. */ },
        prepare: (() throws -> TransferPlan)? = nil,
        sponsorship: Sponsorship? = nil
    ) {
        self.sponsorship = sponsorship
        self.network = network
        self.account = account
        self.transport = transport
        self.track = track
        self.prepare = prepare ?? { [core, id = account.id] in try core.prepareDeployment(accountId: id) }
    }

    /// The status line under the rows: estimating, submitting, a failed quote, or a failure.
    var status: String? {
        switch stage {
        case .estimating:
            SendCopy.deployEstimating

        case .estimateFailed:
            SendCopy.deployEstimateFailed

        case .submitting:
            SendCopy.deploySubmitting

        case .failed:
            failureMessage

        case .held:
            SendCopy.failureDeploymentInProgress

        default:
            nil
        }
    }

    /// The Cost box line: the sponsor when it pays, otherwise the person's maximum fee.
    var costLine: String? {
        guard let fee else { return nil }
        if let sponsor { return SendCopy.deploySponsored.replacingOccurrences(of: "{sponsor}", with: sponsor) }
        return SendCopy.maximumFeePrefix + fee.display
    }

    /// The receipt's title and line: submitted until the chain answers, then deployed.
    var receipt: (title: String, message: String?) {
        stage == .confirmed
            ? (SendCopy.deployConfirmedTitle, SendCopy.deployConfirmedBody)
            : (SendCopy.deploySubmittedTitle, nil)
    }

    /// Quotes the deployment fee. Runs when the screen opens, and again on a press without a quote.
    func quote() async {
        release()
        fee = nil
        stage = .estimating
        guard let plan = try? prepare() else {
            fail(SendFailure(code: .locked, hash: nil))
            return
        }
        track(plan)
        let started = SendDriver(plan: plan, network: network, transport: transport, account: account)
        driver = started
        do {
            let step = try await started.run(from: .start)
            guard case .review = step, let review = plan.currentReview() else {
                stage = .estimateFailed
                return
            }
            if review.alreadyDeployed {
                release()
                stage = .alreadyDeployed
            } else if let deploymentFee = review.deploymentFee, review.canConfirm {
                fee = deploymentFee
                stage = .quoted
                await ask(plan, over: started)
            } else {
                stage = .estimateFailed
            }
        } catch {
            fail(SendFailure(code: .locked, hash: nil))
        }
    }

    /// The Deploy button: submits under the quote on screen, or quotes again when there is none.
    func deploy() async {
        switch stage {
        case .quoted:
            if let offer { await submitSponsored(offer) } else { await submit() }

        case .estimateFailed, .failed:
            await quote()

        default:
            break
        }
    }

    /// Leaving the screen. A sponsored submission already out is left to finish (cancelling it
    /// would leave the core's hold standing with no row for its hash); it closes itself after.
    func close() {
        closed = true
        if !submittingSponsored { release() }
    }

    private func release() {
        offer?.cancel()
        offer = nil
        sponsor = nil
        driver?.plan.cancel()
        driver = nil
    }

    private func submit() async {
        guard let driver else { return }
        stage = .submitting
        let plan = driver.plan
        do {
            switch try await driver.run(from: .confirm) {
            case let .broadcast(hash):
                self.hash = hash
                explorerURL = explorerTransactionUrl(network: network.network, hash: hash).flatMap(URL.init(string:))
                stage = .submitted
                // Submitted is not deployed: the receipt firms up only once the chain answers.
                settle(try await driver.run(from: .proceed))

            case let .failed(failure):
                fail(failure)

            default:
                fail(SendFailure(code: .nodeError, hash: nil))
            }
        } catch {
            // Closed after the signed write was handed out: report it with its hash.
            if stage == .submitting { fail(plan.interruptedFailure() ?? SendFailure(code: .locked, hash: nil)) }
        }
    }

    /// Asks once per visit, with the fee in hand, whether the sponsor pays. A press made before
    /// the answer lands deploys as the screen showed it then.
    private func ask(_ plan: TransferPlan, over driver: SendDriver) async {
        guard let sponsorship, !asked else { return }
        asked = true
        let candidate = sponsorship.offer(plan)
        let step = await SponsoredDeployDriving.drive(candidate, from: .start, over: driver, http: sponsorship.http)
        guard stage == .quoted, self.driver === driver else {
            candidate.cancel()
            return
        }
        switch step {
        case let .offer(.available, name):
            offer = candidate
            sponsor = name

        case .offer(.held, _):
            hold()

        default:
            break
        }
    }

    /// The sponsored Deploy: nothing is signed and no fee is the person's.
    private func submitSponsored(_ offer: any SponsoredDeploymentProtocol) async {
        guard let driver, let sponsorship else { return }
        self.offer = nil
        sponsor = nil
        stage = .submitting
        submittingSponsored = true
        let step = await SponsoredDeployDriving.confirm(offer, over: driver, http: sponsorship.http)
        submittingSponsored = false
        if closed {
            release()
            return
        }
        switch step {
        case let .submitted(transactionHash):
            release()
            hash = transactionHash
            explorerURL = explorerTransactionUrl(network: network.network, hash: transactionHash)
                .flatMap(URL.init(string:))
            stage = .submitted
            await awaitDeployed()

        case .declined:
            // Nothing was sent: the self-paid quote still on screen stands.
            stage = .quoted

        case .outcomeUnknown:
            hold()

        case let .failed(message) where message == SendCopy.failureDeploymentInProgress:
            hold()

        case let .failed(message) where message == Self.alreadyDeployedMessage:
            await quote()

        case let .failed(message):
            // The core's sentence as the extension shows it (`errorLine`), else "Deployment failed".
            release()
            failureMessage = FriendlyError.message(message, context: SendCopy.deployFailed)
            stage = .failed

        default:
            release()
            failureMessage = SendCopy.deployFailed
            stage = .failed
        }
    }

    /// The hold: one sentence, no Deploy, no Cost box, and a re-check every 5 s while shown.
    private func hold() {
        release()
        fee = nil
        stage = .held
        Task { [weak self] in
            while let self, stage == .held, !closed {
                try? await Task.sleep(for: .seconds(Self.recheckSeconds))
                await recheck()
            }
        }
    }

    /// Re-quotes while held: the chain showing the account deployed repaints it deployed; the
    /// hold ending brings back the self-paid quote (the sponsor is not asked again).
    private func recheck() async {
        guard stage == .held, !closed, let sponsorship, let plan = try? prepare() else { return }
        track(plan)
        let started = SendDriver(plan: plan, network: network, transport: transport, account: account)
        guard case .review = try? await started.run(from: .start), let review = plan.currentReview(),
              stage == .held, !closed else {
            plan.cancel()
            return
        }
        if review.alreadyDeployed {
            plan.cancel()
            stage = .alreadyDeployed
            return
        }
        let probe = sponsorship.offer(plan)
        // A sponsor request means no hold stands: never send it from a re-check.
        var step = probe.advance(reply: .start)
        if case let .rpc(id, body) = step {
            step = await probe.advance(reply: .rpc(id: id, body: started.read(id: id, body: body)))
        }
        probe.cancel()
        guard case .offer(.held, _) = step else {
            if let deploymentFee = review.deploymentFee, review.canConfirm, stage == .held, !closed {
                driver = started
                fee = deploymentFee
                stage = .quoted
            } else {
                plan.cancel()
                if stage == .held { stage = .estimateFailed }
            }
            return
        }
        plan.cancel()
    }

    /// After a sponsored submit there is no plan to follow: the receipt firms up once the
    /// account reads as deployed.
    private func awaitDeployed() async {
        // ponytail: a deployment-state poll, not the extension's awaitDeployOutcome on the relay's
        // hash; a reverted sponsored deployment keeps "submitted" until the Activity row settles it.
        guard let sponsorship else { return }
        for _ in 0..<Self.deployedReads where stage == .submitted && !closed {
            if await sponsorship.deployed() {
                stage = .confirmed
                return
            }
            try? await Task.sleep(for: .seconds(Self.recheckSeconds))
        }
    }

    /// The chain's answer after the broadcast. Pending keeps the submitted receipt; a rejected or
    /// reverted deployment is a failure, never a "deployed" receipt.
    private func settle(_ step: SendStep) {
        guard case let .finished(status, _, _) = step else { return }
        switch status {
        case .accepted, .preconfirmed:
            stage = .confirmed

        case .pending:
            break

        case .rejected:
            failureMessage = SendCopy.rejectedMessage
            stage = .failed

        case .reverted:
            failureMessage = SendCopy.revertedMessage
            stage = .failed
        }
    }

    private func fail(_ failure: SendFailure) {
        if failure.code == .deploymentInProgress, failure.hash == nil {
            hold()
            return
        }
        failureMessage = SendFailureText.message(failure)
        hash = failure.hash
        driver = nil
        stage = .failed
    }
}
