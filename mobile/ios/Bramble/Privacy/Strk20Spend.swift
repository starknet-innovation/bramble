import BrambleCore
import Foundation
import Observation

/// A private send or unshield of one token out of this account's private balance
/// (`prepareStrk20PrivateSend` / `prepareStrk20Unshield`), the extension's Send with a private
/// source (`transfer-mode.ts`). The core reads, prices, quotes the relay and freezes the review;
/// Confirm proves the reviewed action and hands it to the relay once. Leaving before Confirm cancels
/// the session; from Confirm on, the run outlives the screen so the relay's answer is always settled.
@MainActor
@Observable
final class Strk20Spend {
    /// Which balance the value lands in: private (a private send) or public (an unshield).
    enum Destination {
        case privateBalance
        case publicBalance
    }

    enum Stage: Equatable {
        case form
        case proving
        case review(Strk20SpendReview)
        case working
        /// The relay took it: a hash, still pending on Starknet (its receipt is not watched here).
        case submitted(String)
        /// `retry` is false when another attempt is refused the same way (`Strk20Activation.retries`).
        case failure(String, unknown: Bool, retry: Bool)
    }

    var amount = ""
    var recipient: String
    var destination: Destination
    private(set) var stage: Stage = .form
    private(set) var started = Date()
    let token: TokenInfo
    /// The core's frozen review once shown; its `kind` and recipient name the mode from then on.
    /// It also carries `feeRevealsSentAsset` and `expiresAtMs` (the core refuses an expired review
    /// at Confirm with `ReviewChanged`); neither has a line on screen yet.
    private(set) var reviewed: Strk20SpendReview?

    private let network: NetworkInfo
    /// This account's address: the form's first recipient, and the review's sender.
    let accountAddress: String
    /// Opens the core's session: (amount, recipient, destination) → session.
    private let prepare: (String, String, Destination) throws -> Strk20SpendSessionProtocol
    private let transports: (privacy: PrivacyTransport, rpc: RpcTransport)
    private let spent: () async -> Void
    private var session: Strk20SpendSessionProtocol?
    private var prover: Strk20ProofDriver?
    /// The run `begin` or `submit` started; `close` cancels a review run, never a confirmed one.
    private var work: Task<Void, Never>?

    /// Opens on the account's own public address (an unshield); `spent` runs once the relay takes it.
    init(
        network: NetworkInfo,
        accountAddress: String,
        token: TokenInfo,
        destination: Destination,
        transports: (privacy: PrivacyTransport, rpc: RpcTransport),
        prepare: @escaping (String, String, Destination) throws -> Strk20SpendSessionProtocol,
        spent: @escaping () async -> Void
    ) {
        self.network = network
        self.accountAddress = accountAddress
        self.token = token
        self.destination = destination
        self.transports = transports
        self.prepare = prepare
        self.spent = spent
        recipient = accountAddress
    }

    /// The extension's mode: an unshield moves value to the account's own public balance; every
    /// other private spend, a payment to someone, is a send (`transferModeFor`). Once reviewed, the
    /// review's kind and recipient decide, not the form.
    var unshields: Bool {
        if let reviewed {
            return reviewed.kind == .unshield && Self.same(reviewed.recipient, accountAddress)
        }
        return destination == .publicBalance && Self.same(recipient, accountAddress)
    }

    /// "Review": a task this model owns, so `close` cancels it; a no-op unless the form is shown.
    @discardableResult
    func begin() -> Task<Void, Never>? {
        guard stage == .form else { return nil }
        close()
        stage = .proving
        let run = Task { await review() }
        work = run
        return run
    }

    /// Reads, prices and quotes the spend until the core's frozen review.
    func review() async {
        stage = .proving
        started = Date()
        let endpoint = RpcEndpoint(network: network, transport: transports.rpc)
        // A fixture launch answers the price read too, so it stays off the network.
        let http = transports.privacy as? PortfolioTransport ?? BoundedHttp.shared
        let driver = Strk20ProofDriver(
            endpoint: endpoint, network: network.network, privacy: transports.privacy, http: http
        )
        prover = driver
        reviewed = nil
        do {
            let opened = try prepare(amount, recipient, destination)
            session = opened
            let first = try opened.advance(reply: .start(nowMs: 0))
            let step = try await driver.spend(opened, from: first)
            if case let .review(review) = step {
                reviewed = review
                stage = .review(review)
            } else {
                fail(nil)
            }
        } catch is CancellationError {
            close()
        } catch let error as Strk20SpendError {
            fail(error)
        } catch let error as Strk20ProofError {
            fail(.Proof(error: error))
        } catch {
            fail(nil)
        }
    }

    /// "Confirm" as a task this model owns and `close` leaves running, so the relay's answer is
    /// settled even when the screen is gone. A no-op unless the review is on screen: the stage
    /// leaves the review at once, so a second tap does nothing.
    @discardableResult
    func submit() -> Task<Void, Never>? {
        guard case .review = stage else { return nil }
        stage = .working
        let run = Task { await send() }
        work = run
        return run
    }

    /// "Confirm" awaited in place (tests); the same guard as `submit`.
    func confirm() async {
        guard case .review = stage else { return }
        stage = .working
        await send()
    }

    /// Proves the reviewed action and hands it to the relay once. The session is detached first, so
    /// nothing else can cancel it while the relay write is outstanding.
    private func send() async {
        guard let session, let prover else {
            fail(nil)
            return
        }
        self.session = nil
        do {
            let unixMs = UInt64(Date().timeIntervalSince1970 * Self.millisecondsPerSecond)
            let end = try await prover.spend(session, from: try session.confirm(unixMs: unixMs))
            switch end {
            case let .submitted(hash):
                stage = .submitted(hash)
                await spent()

            case .outcomeUnknown:
                let unknown = SendFailureText.message(SendFailure(code: .submissionIndeterminate, hash: nil))
                stage = .failure(unknown, unknown: true, retry: false)

            default:
                fail(nil)
            }
        } catch let error as Strk20SpendError {
            fail(error)
        } catch let error as Strk20ProofError {
            fail(.Proof(error: error))
        } catch {
            fail(nil)
        }
    }

    /// Back from the review or a failure to the form, closing the session.
    func edit() {
        close()
        reviewed = nil
        stage = .form
    }

    /// Abandons a review run and closes its session (the screen left, or a new attempt). Once
    /// confirmed it does nothing: the run settles the relay's answer on its own and then refreshes
    /// the balances, which leaving the receipt must not cancel.
    func close() {
        if stage == .working { return }
        if case .submitted = stage { return }
        work?.cancel()
        work = nil
        _ = session?.cancel()
        session = nil
    }

    private func fail(_ raw: String?) {
        close()
        stage = .failure(FriendlyError.message(raw ?? ""), unknown: false, retry: true)
    }

    private func fail(_ error: Strk20SpendError) {
        close()
        let retry = if case let .Proof(proof) = error { Strk20Activation.retries(proof) } else { true }
        let message = FriendlyError.message(Self.raw(error, unshield: destination == .publicBalance) ?? "")
        stage = .failure(message, unknown: false, retry: retry)
    }

    private static let millisecondsPerSecond: Double = 1_000

    /// Two spellings of one address, by the core's canonical form.
    static func same(_ lhs: String, _ rhs: String) -> Bool {
        guard let left = validateRecipient(input: lhs) else { return false }
        return left == validateRecipient(input: rhs)
    }

    /// The text the extension's `friendlyError` reads for a spend refusal, so `FriendlyError` gives
    /// its copy. Where the extension has no line for a core refusal, the core's own sentence.
    static func raw(_ error: Strk20SpendError, unshield: Bool) -> String? {
        let preparation = unshield ? "unshielding preparation failed" : "private send preparation failed"
        switch error {
        case let .Proof(proof):
            return Strk20Activation.raw(proof)

        case .InvalidRecipient:
            return SendCopy.invalidRecipient

        case .PoisonedRecipient:
            return SendCopy.poisonedBlock

        case let .InvalidAmount(reason):
            return Strk20Activation.amountCopy(reason)

        case .AmountOutsideRange:
            return SendCopy.amountInvalid

        case .AccountUndeployed:
            return "deploy this account before activating private balances"

        case .SenderUnregistered:
            return unshield
                ? "activate private balances before unshielding"
                : "activate private balances before sending privately"

        case .RecipientUnregistered:
            return "the recipient has not activated private balances"

        case .UnknownToken, .InvalidQuote:
            return preparation

        case .InsufficientFunds:
            return "Shielded funds cannot cover the amount and fee"

        case .ReviewChanged:
            return "Private spend terms expired or changed. Review the payment again."

        case .ProofExpired:
            return "The private proof expired before submission. Review the payment again."
        }
    }
}
