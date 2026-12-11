import BrambleCore
import Foundation
import Observation

/// What the activation review shows (`preparationDetails` in `privacy-views.ts`): the quoted
/// network fee and the pool. No pool fee: the core re-reads it before approving, and its
/// registration review does not carry the figure it signs (docs/privacy.md §11), so a fee read
/// earlier could differ from the one approved.
struct ActivationReview: Equatable {
    /// "Maximum network fee", as the send plan quoted it; nil when the estimate failed.
    let maxFee: String?
    /// The pool fee the registration approves, in STRK (`Review.pool_fee_fri`); nil when none.
    let poolFee: String?
    let pool: String?
    let network: String
    /// The reviewed calls, in the core's words.
    let summary: String
    let canConfirm: Bool
}

/// Activation (`startActivation` in the extension): the core prepares the registration proof,
/// `Strk20ProofDriver` relays it, and the review is an ordinary send plan quoted and broadcast by
/// `SendDriver` on the node that proved the chain. Nothing is signed before Confirm; leaving
/// cancels the proof session or the plan.
@MainActor
@Observable
final class Strk20Activation {
    enum Stage: Equatable {
        case proving
        case review(ActivationReview)
        case working
        case success
        /// `unknown` is the extension's warning severity: the write may be on chain. `retry` is
        /// false when trying again cannot succeed (an earlier write no check can confirm).
        case failure(String, unknown: Bool, retry: Bool)
    }

    private static let friDecimals: UInt8 = 18
    private static let friFractionDigits: UInt8 = 6

    private(set) var stage: Stage = .proving
    private(set) var progress: Strk20Progress?
    private(set) var started = Date()

    private let core: WalletCore
    private let network: NetworkInfo
    private let account: AccountRecord
    private let transports: (privacy: PrivacyTransport, rpc: RpcTransport)
    private let reading: PrivacyState?
    private let track: (TransferPlan) -> Void
    private let registered: () async -> Void
    private var driver: SendDriver?
    /// The proving run `begin` started, cancelled by `close` so leaving abandons the proof.
    private var work: Task<Void, Never>?

    /// `reading` is the settled private-balance read the journey started from (pool and pool
    /// fee); `registered` runs once the chain accepts the registration.
    init(
        core: WalletCore,
        network: NetworkInfo,
        account: AccountRecord,
        transports: (privacy: PrivacyTransport, rpc: RpcTransport),
        reading: PrivacyState?,
        track: @escaping (TransferPlan) -> Void,
        registered: @escaping () async -> Void
    ) {
        self.core = core
        self.network = network
        self.account = account
        self.transports = transports
        self.reading = reading
        self.track = track
        self.registered = registered
    }

    /// Starts `start` as a task this model owns (Try again), so `close` cancels it.
    @discardableResult
    func begin() -> Task<Void, Never> {
        close()
        let run = Task { await start() }
        work = run
        return run
    }

    /// Proves the registration and quotes it. A cancelled task (the screen left) cancels the
    /// proof session and shows nothing.
    func start() async {
        closePlan()
        stage = .proving
        progress = nil
        started = Date()
        let endpoint = RpcEndpoint(network: network, transport: transports.rpc)
        let proof = Strk20ProofDriver(endpoint: endpoint, network: network.network, privacy: transports.privacy)
        do {
            let session = try core.prepareStrk20Registration(accountId: account.id)
            let step = try await proof.prepare(session) { [weak self] progress in await self?.show(progress) }
            guard case let .review(plan, poolFeeFri) = step else {
                fail(nil)
                return
            }
            track(plan)
            let send = SendDriver(plan: plan, endpoint: endpoint, account: account)
            driver = send
            switch try await send.run(from: .start) {
            case .review:
                if let review = plan.currentReview() {
                    stage = .review(details(review, poolFeeFri: poolFeeFri))
                } else {
                    fail(nil)
                }

            case let .failed(failure):
                fail(failure)

            default:
                fail(nil)
            }
        } catch is CancellationError {
            close()
        } catch let error as Strk20ProofError {
            fail(error)
        } catch {
            fail(nil)
        }
    }

    /// "Activate private balances": signs and broadcasts the reviewed plan, then waits for the chain.
    func confirm() async {
        guard let driver, case .review = stage else { return }
        stage = .working
        let plan = driver.plan
        do {
            switch try await driver.run(from: .confirm) {
            case .broadcast:
                settle(try await driver.run(from: .proceed))

            case let .failed(failure):
                fail(failure)

            default:
                fail(SendFailure(code: .nodeError, hash: nil))
            }
        } catch {
            fail(plan.interruptedFailure() ?? SendFailure(code: .locked, hash: nil))
        }
        if stage == .success { await registered() }
    }

    /// Abandons a proof in flight and closes the open plan (the screen left, or a new attempt).
    func close() {
        work?.cancel()
        work = nil
        closePlan()
    }

    private func closePlan() {
        driver?.plan.cancel()
        driver = nil
    }

    private func show(_ progress: Strk20Progress) { self.progress = progress }

    private func details(_ review: TransferReview, poolFeeFri: String) -> ActivationReview {
        ActivationReview(
            maxFee: review.fee?.display,
            poolFee: Self.strk(fri: poolFeeFri),
            pool: reading?.poolAddress,
            network: network.name.replacingOccurrences(of: "Starknet ", with: ""),
            summary: review.summary,
            canConfirm: review.canConfirm
        )
    }

    /// The chain's answer: accepted is Registered; pending is a status unknown, never success.
    private func settle(_ step: SendStep) {
        guard case let .finished(status, hash, _) = step else {
            fail(nil)
            return
        }
        switch status {
        case .accepted, .preconfirmed:
            driver = nil
            stage = .success

        case .pending:
            fail(SendFailure(code: .submissionIndeterminate, hash: hash))

        case .rejected:
            fail(SendCopy.rejectedMessage)

        case .reverted:
            fail(SendCopy.revertedMessage)
        }
    }

    private func fail(_ failure: SendFailure) {
        driver = nil
        let unknown = SendFailureText.mayHaveReachedChain(failure.code)
        stage = .failure(SendFailureText.message(failure), unknown: unknown, retry: true)
    }

    private func fail(_ raw: String?) {
        closePlan()
        stage = .failure(FriendlyError.message(raw ?? ""), unknown: false, retry: true)
    }

    private func fail(_ error: Strk20ProofError) {
        closePlan()
        stage = .failure(FriendlyError.message(Self.raw(error) ?? ""), unknown: false, retry: Self.retries(error))
    }

    /// `formatFri`: a FRI amount (`0x` hex, as the read reports it, or base 10, as the shield review
    /// does) as STRK with at most six fraction digits; nil for zero or a malformed amount.
    static func strk(fri: String) -> String? {
        let digits = fri.allSatisfy { $0.isASCII && $0.isNumber } ? fri : nil
        let decimal = fri.hasPrefix("0x") ? decimal(hex: fri) : digits
        guard let decimal, decimal.contains(where: { $0 != "0" }),
              let text = try? formatTokenAmount(raw: decimal, decimals: friDecimals, maxFraction: friFractionDigits)
        else { return nil }
        return "\(text) STRK"
    }

    /// A `0x` hex integer in base 10 (amounts exceed `UInt64`); nil when malformed.
    static func decimal(hex: String) -> String? {
        let hexBase = 16
        let decimalBase = 10
        let body = hex.dropFirst("0x".count)
        guard hex.hasPrefix("0x"), !body.isEmpty else { return nil }
        var digits: [Int] = [0] // base 10, least significant first
        for character in body {
            guard var carry = character.hexDigitValue else { return nil }
            for index in digits.indices {
                let value = digits[index] * hexBase + carry
                digits[index] = value % decimalBase
                carry = value / decimalBase
            }
            while carry > 0 {
                digits.append(carry % decimalBase)
                carry /= decimalBase
            }
        }
        return digits.reversed().map(String.init).joined()
    }

    /// Whether trying again can succeed. Not after an earlier write no check can confirm: that
    /// needs "Unlock private transactions" in Settings (docs/privacy.md §11).
    static func retries(_ error: Strk20ProofError) -> Bool {
        if case .Maturity(.Stranded) = error { return false }
        return true
    }

    /// The text the extension's `friendlyError` reads for a refusal, so `FriendlyError` gives
    /// the extension's copy: its own message where its catalog has one, else the core's
    /// `Display`. Nil reads the generic fallback.
    static func raw(_ error: Strk20ProofError) -> String? {
        switch error {
        case let .Maturity(maturity):
            maturityRaw(maturity)

        case let .Privacy(privacy):
            privacyRaw[privacy]

        case let .InvalidShieldAmount(reason):
            amountCopy(reason)

        case let .Send(.InvalidAmount(reason)):
            amountCopy(reason)

        case .Send(.Locked):
            "wallet locked"

        case .WaitExceeded:
            "STRK20 proof preparation exceeded its time budget"

        default:
            refusals.first { $0.0 == error }?.1
        }
    }

    private static let strk20Down = "strk20 services unavailable"

    private static func maturityRaw(_ error: Strk20MaturityError) -> String {
        switch error {
        case .ServiceUnavailable:
            strk20Down

        case .Unresolved:
            "\(strk20Down): an earlier private transaction from this account may still be in progress"

        case .Stranded:
            "\(strk20Down): an earlier private transaction from this account may still be in progress, "
                + "and no check can confirm it"

        case let .WaitExceeded(seconds):
            "\(strk20Down): waiting for pool maturity did not finish within \(seconds) s"
        }
    }

    private static let privacyRaw: [PrivacyError: String] = [
        .Locked: "wallet locked",
        .LedgerAccount: "Private balances are not available for Ledger accounts",
        .NotConfigured: "Private balances are not configured for this network"
    ]

    static func amountCopy(_ reason: SendAmountError) -> String {
        switch reason {
        case .notPositive:
            SendCopy.amountGate

        case .tooManyDecimals:
            SendCopy.amountTooManyDecimals

        case .invalid, .tooLarge:
            SendCopy.amountInvalid
        }
    }

    private static let refusals: [(Strk20ProofError, String)] = [
        (.WrongChain, "The RPC reported a different network"),
        (.AlreadyRegistered, "Private balances are already active"),
        (.ServiceUnavailable, strk20Down),
        (.RateLimited, "strk20 services unavailable (rate limited; retry shortly)"),
        (.PrivacyLeak, "strk20 privacy leak"),
        (.InvalidShieldRecipient, "Enter a valid Starknet address"),
        (.UnknownShieldToken, "Unknown shield token"),
        (.ShieldAmountOutsideField, "Amount is outside the Starknet field range"),
        (.PoisonedShieldRecipient, "This recipient resembles a trusted address"),
        (.ShieldAccountUndeployed, "Deploy the account before shielding"),
        (.ShieldSenderUnregistered, "Activate private balances before shielding an asset"),
        (.ShieldRecipientUnregistered, "The recipient has not activated private balances"),
        (.OtherWallet, PrivacyCopy.otherWalletAction),
        (.RegistrationUnchecked, PrivacyCopy.registrationUnchecked),
        (.InsufficientShieldBalance, "The public balance cannot cover the shield and its fees"),
        (.ShieldChanged, "Private balances changed. Review the shield again."),
        (.Refused, "STRK20 proof preparation was refused")
    ]
}
