import BrambleCore
import Foundation
import Observation

/// The read-only Home flag's recovery action (`bindRecoverAccount` in `recovery-ui.ts`): removing a
/// Braavos 2FA signer or a Ready guardian with the recovery phrase. Consequential, so it is a review
/// followed by an explicit confirmation: the first press runs the core's recovery plan to its
/// review and arms the confirmation, which states the consequence, the timing, who can still
/// cancel, and the maximum fee. Confirm is the acknowledgement and submits exactly that plan; the
/// core re-checks the chain at submit and refuses if the step changed. The armed confirmation
/// never outlives its review: it resets on Cancel, after `confirmTTL`, and when the caller drops it
/// (an account, network or verdict change). A broadcast is never retried; a retry starts from a new
/// review.
@MainActor
@Observable
final class RecoveryFlowModel {
    enum Stage: Equatable {
        case idle
        /// Running the plan to its review.
        case reviewing
        /// The confirmation is up, stating this review.
        case armed(RecoveryReview)
        case submitting
    }

    /// `RECOVERY_CONFIRM_TTL_MS`: how long an armed confirmation stays up, in seconds.
    private static let confirmSeconds = 60
    /// `RECOVERY_CONFIRM_TTL_MS`: how long an armed confirmation stays up.
    static let confirmTTL: Duration = .seconds(confirmSeconds)

    /// The step the plan was opened for (from the latest verdict).
    let step: RecoveryStep
    private(set) var stage: Stage = .idle

    private let network: NetworkInfo
    private let account: AccountRecord
    private let transport: RpcTransport
    private let ttl: Duration
    private let track: (TransferPlan) -> Void
    private let prepare: () throws -> TransferPlan
    private var driver: SendDriver?
    private var expiry: Task<Void, Never>?

    init(
        core: WalletCore,
        network: NetworkInfo,
        account: AccountRecord,
        step: RecoveryStep,
        transport: RpcTransport,
        ttl: Duration = RecoveryFlowModel.confirmTTL,
        track: @escaping (TransferPlan) -> Void = { _ in /* Nothing tracks the plan. */ }
    ) {
        self.step = step
        self.network = network
        self.account = account
        self.transport = transport
        self.ttl = ttl
        self.track = track
        prepare = { [core, id = account.id] in try core.prepareRecovery(accountId: id, step: step) }
    }

    /// Runs the plan to its review and arms the confirmation. Nil once armed; otherwise the error
    /// toast: the core's refusal sentence when it gave one, else "Couldn't review the recovery".
    func review() async -> String? {
        guard stage == .idle else { return nil }
        stage = .reviewing
        let plan: TransferPlan
        do {
            plan = try prepare()
        } catch {
            stage = .idle
            guard case let SendError.RecoveryRefused(reason) = error else { return RecoveryCopy.reviewFailed }
            return recoveryRefusalMessage(reason: reason) ?? RecoveryCopy.reviewFailed
        }
        track(plan)
        let started = SendDriver(plan: plan, network: network, transport: transport, account: account)
        driver = started
        let next = try? await started.run(from: .start)
        // Dropped while the review was in flight: never arm a confirmation nobody asked for.
        guard stage == .reviewing, driver === started else { return nil }
        guard case .review = next, plan.currentReview()?.canConfirm == true, let review = plan.recoveryReview() else {
            close()
            stage = .idle
            guard case let .failed(failure) = next else { return RecoveryCopy.reviewFailed }
            return Self.reviewFailure(failure)
        }
        stage = .armed(review)
        expiry = Task { [weak self, ttl] in
            try? await Task.sleep(for: ttl)
            guard !Task.isCancelled else { return }
            self?.cancel()
        }
        return nil
    }

    /// Submits the armed plan. The toast to show and whether it is a success; nil when nothing is
    /// armed. The confirmation is spent either way.
    func confirm() async -> (message: String, succeeded: Bool)? {
        guard case let .armed(review) = stage, let driver else { return nil }
        expiry?.cancel()
        expiry = nil
        stage = .submitting
        let plan = driver.plan
        let outcome: (message: String, succeeded: Bool)
        do {
            switch try await driver.run(from: .confirm) {
            case .broadcast:
                outcome = (Self.submitted(review), true)

            case let .failed(failure):
                outcome = (SendFailureText.message(failure), false)

            default:
                outcome = (RecoveryCopy.submitFailed, false)
            }
        } catch {
            // Closed after the signed write was handed out: report it with its hash.
            outcome = (plan.interruptedFailure().map(SendFailureText.message) ?? RecoveryCopy.submitFailed, false)
        }
        close()
        stage = .idle
        return outcome
    }

    /// Cancel, the expiry, or a change that drops the confirmation: closes the plan. A submission
    /// in flight is left to finish.
    func cancel() {
        guard stage != .submitting else { return }
        close()
        stage = .idle
    }

    private func close() {
        expiry?.cancel()
        expiry = nil
        driver?.plan.cancel()
        driver = nil
    }

    /// A review that failed short of its confirmation: a recovery refusal's own sentence, any other
    /// failure as the send flow words it (`errorDetails` in `recovery-ui.ts`: the node's error, for
    /// one).
    nonisolated static func reviewFailure(_ failure: SendFailure) -> String {
        guard failure.code == .recoveryRefused else { return SendFailureText.message(failure) }
        return recoveryRefusalMessage(reason: failure.detail ?? "") ?? RecoveryCopy.reviewFailed
    }

    /// `submittedCopy`: the success toast per step.
    nonisolated static func submitted(_ review: RecoveryReview) -> String {
        switch review.step {
        case .twoFactor:
            RecoveryCopy.braavosStarted

        case .guardianComplete:
            RecoveryCopy.guardianRemoved

        case .guardianStart:
            RecoveryCopy.removalStarted
        }
    }
}
