import BrambleCore
import Foundation
import Observation

/// A shield of one token into this account's private balance (`prepareStrk20Shield`, recipient
/// nil). The core asks the sponsor first: a yes hands a `Strk20SponsoredShieldPlan` (the sponsor
/// pays the pool fee and gas, relayed once), anything else a self-paid `Strk20ShieldPlan` whose
/// send and check steps this model relays on the node that proved the chain. Nothing is signed
/// before Confirm; leaving before it cancels the session or the plan, and a confirmed sponsored
/// write runs on without the screen. A first shield also activates (`activates`).
@MainActor
@Observable
final class Strk20Shield {
    enum Stage: Equatable {
        case amount
        case proving
        case review(Strk20ShieldReview)
        case sponsoredReview(Strk20SponsoredShieldReview)
        case working
        /// The sponsor's relay took it: a hash, still pending on Starknet (Activity settles it).
        case submitted(String)
        /// The receipt line, "{amount} {symbol} shielded into your private balance".
        case success(String)
        /// `retry` is false when another attempt is refused the same way (`Strk20Activation.retries`).
        case failure(String, unknown: Bool, retry: Bool)
    }

    var amount = ""
    private(set) var stage: Stage = .amount
    private(set) var progress: Strk20Progress?
    private(set) var started = Date()
    let token: TokenInfo

    private let core: WalletCore
    private let network: NetworkInfo
    private let account: AccountRecord
    private let transports: (privacy: PrivacyTransport, rpc: RpcTransport)
    private let track: (Strk20ShieldPlan) -> Void
    private let shielded: () async -> Void
    private var plan: Strk20ShieldPlan?
    /// The sponsor's frozen offer; not tracked for lock, since the core refuses it after one.
    private var sponsored: Strk20SponsoredShieldPlanProtocol?
    private var prover: Strk20ProofDriver?
    /// The proving run `begin` started, cancelled by `close` so leaving abandons the proof.
    private var work: Task<Void, Never>?

    /// `track` registers the plan so a lock closes it; `shielded` runs once the chain accepts.
    init(
        core: WalletCore,
        network: NetworkInfo,
        account: AccountRecord,
        token: TokenInfo,
        transports: (privacy: PrivacyTransport, rpc: RpcTransport),
        track: @escaping (Strk20ShieldPlan) -> Void,
        shielded: @escaping () async -> Void
    ) {
        self.core = core
        self.network = network
        self.account = account
        self.token = token
        self.transports = transports
        self.track = track
        self.shielded = shielded
    }

    /// "Review shield" as a task this model owns, so `close` cancels it; a no-op while proving.
    @discardableResult
    func begin() -> Task<Void, Never>? {
        guard stage == .amount else { return nil }
        close()
        stage = .proving
        let run = Task { await review() }
        work = run
        return run
    }

    /// "Review shield": proves the shield for `amount` and quotes it.
    func review() async {
        closePlan()
        stage = .proving
        progress = nil
        started = Date()
        let endpoint = RpcEndpoint(network: network, transport: transports.rpc)
        let proof = Strk20ProofDriver(endpoint: endpoint, network: network.network, privacy: transports.privacy)
        prover = proof
        do {
            let session = try core.prepareStrk20Shield(
                accountId: account.id, tokenAddress: token.address, amount: amount, recipient: nil
            )
            let step = try await proof.prepare(session) { [weak self] progress in await self?.show(progress) }
            if case let .sponsoredShieldReview(offer) = step {
                // Left while proving: never keep an offer `close` can no longer reach.
                if Task.isCancelled {
                    offer.cancel()
                    return
                }
                sponsored = offer
                stage = .sponsoredReview(offer.review())
                return
            }
            guard case let .shieldReview(shieldPlan) = step else {
                fail(nil)
                return
            }
            plan = shieldPlan
            track(shieldPlan)
            let quoted = try await relay(.start)
            if case .review = quoted, let review = shieldPlan.currentReview() {
                stage = .review(review)
            } else {
                settle(quoted)
            }
        } catch is CancellationError {
            close()
        } catch let error as Strk20ProofError {
            fail(error)
        } catch {
            fail(nil)
        }
    }

    /// "Confirm and shield": signs and broadcasts the reviewed shield, then waits for the chain.
    func confirm() async {
        if case .sponsoredReview = stage {
            await confirmSponsored()
            return
        }
        guard let plan, case .review = stage else { return }
        stage = .working
        do {
            let step = try await relay(.confirm)
            if case .broadcast = step {
                settle(try await relay(.proceed))
            } else {
                settle(step)
            }
        } catch let error as Strk20ProofError {
            // A check refusal (pool fees or balances changed) before anything was broadcast.
            if let failure = plan.interruptedFailure(), SendFailureText.mayHaveReachedChain(failure.code) {
                fail(failure)
            } else {
                fail(error)
            }
        } catch {
            fail(plan.interruptedFailure() ?? SendFailure(code: .locked, hash: nil))
        }
        if case .success = stage { await shielded() }
    }

    /// Hands the sponsor's reviewed offer to its relay once. The plan is detached first, so leaving
    /// cannot cancel it while the write is outstanding.
    private func confirmSponsored() async {
        guard let offer = sponsored, let prover else {
            fail(nil)
            return
        }
        sponsored = nil
        stage = .working
        // Until the driver owns the offer, a refusal here must cancel it to release its claim.
        var driven = false
        do {
            let first = try offer.advance(reply: .confirm)
            driven = true
            switch try await prover.sponsored(offer, from: first) {
            case let .submitted(hash):
                stage = .submitted(hash)
                await shielded()

            case .outcomeUnknown:
                let unknown = SendFailureText.message(SendFailure(code: .submissionIndeterminate, hash: nil))
                stage = .failure(unknown, unknown: true, retry: false)

            default:
                fail(nil)
            }
        } catch let error as Strk20ProofError {
            if !driven { offer.cancel() }
            fail(error)
        } catch {
            if !driven { offer.cancel() }
            fail(nil)
        }
    }

    /// Back from the review to the amount, closing the reviewed plan.
    func edit() {
        closePlan()
        stage = .amount
    }

    /// Abandons a proof in flight and closes the open plan (the screen left, or a new attempt).
    func close() {
        work?.cancel()
        work = nil
        closePlan()
    }

    private func closePlan() {
        plan?.cancel()
        plan = nil
        sponsored?.cancel()
        sponsored = nil
    }

    private func show(_ progress: Strk20Progress) { self.progress = progress }

    /// Relays the plan's send and check steps until it needs the person or ends.
    private func relay(_ initial: StepReply) async throws -> SendStep {
        guard let plan, let prover else { return .failed(failure: SendFailure(code: .locked, hash: nil)) }
        var reply = initial
        while true {
            switch try plan.advance(reply: reply) {
            case let .check(id, body, _, deadlineMs, _):
                reply = await prover.check(id: id, body: body, deadline: deadlineMs)

            case let .send(.rpc(id, body, purpose, isWrite)):
                reply = await prover.endpoint.exchange(id: id, body: body, purpose: purpose, write: isWrite)

            case let .send(.wait(delayMs)):
                try await Task.sleep(for: .milliseconds(Int(clamping: delayMs)))
                reply = .waitElapsed

            case .send(.device), .send(.deviceRetry):
                // Privacy never runs for a Ledger account (the core's Ledger blocker).
                plan.cancel()
                return .failed(failure: SendFailure(code: .signingFailed, hash: nil))

            case let .send(step):
                return step
            }
        }
    }

    /// Anything but a review: the chain's answer or a failure. Pending is status unknown.
    private func settle(_ step: SendStep) {
        switch step {
        case let .finished(status, hash, _):
            switch status {
            case .accepted, .preconfirmed:
                let review = plan?.currentReview()
                plan = nil
                stage = .success(PrivacyCopy.shieldReceipt
                    .replacingOccurrences(of: "{amount}", with: review?.amount ?? amount)
                    .replacingOccurrences(of: "{symbol}", with: token.symbol))

            case .pending:
                fail(SendFailure(code: .submissionIndeterminate, hash: hash))

            case .rejected:
                fail(SendCopy.rejectedMessage)

            case .reverted:
                fail(SendCopy.revertedMessage)
            }

        case let .failed(failure):
            fail(failure)

        default:
            fail(nil)
        }
    }

    private func fail(_ failure: SendFailure) {
        plan = nil
        let unknown = SendFailureText.mayHaveReachedChain(failure.code)
        stage = .failure(SendFailureText.message(failure), unknown: unknown, retry: true)
    }

    private func fail(_ raw: String?) {
        closePlan()
        stage = .failure(FriendlyError.message(raw ?? ""), unknown: false, retry: true)
    }

    private func fail(_ error: Strk20ProofError) {
        closePlan()
        let message = FriendlyError.message(Strk20Activation.raw(error) ?? "")
        stage = .failure(message, unknown: false, retry: Strk20Activation.retries(error))
    }
}
