import BrambleCore
import Foundation
import Observation

/// A scope's shadow account balance read (`prepareStrk20ShadowBalances`, the extension's
/// `readShadowAccounts`), run only when the person taps Check balances: the first request sends the
/// scope's partial commitment and the balance reads name each shadow address, so the RPC node can
/// link them. The core builds every body and judges every reply; nothing here reads one.
enum ShadowBalances {
    /// What a read gave: the listed accounts, or the extension's text for the refusal.
    enum Outcome: Equatable {
        case listed(Strk20ShadowBalances)
        case failed(String)
    }

    /// Runs `read` to its end on `endpoint`. A refusal to open is the core's `InvalidInput` text.
    @MainActor
    static func run(_ open: () throws -> Strk20ShadowBalanceReadProtocol, endpoint: RpcEndpoint) async -> Outcome {
        let read: Strk20ShadowBalanceReadProtocol
        do { read = try open() } catch { return .failed(raw(error) ?? unavailable) }
        do {
            var step = try read.start()
            while true {
                switch step {
                case let .read(requests, delayMs):
                    step = try read.answer(responses: await send(requests, delayMs: delayMs, endpoint: endpoint))

                case let .done(balances):
                    return .listed(balances)

                case let .failed(error):
                    return .failed(error)
                }
            }
        } catch {
            return .failed(unavailable)
        }
    }

    // ponytail: sent one after another; the extension sends a batch (at most 4) together. Race them
    // if the scan ever feels slow.

    /// One read batch on `endpoint` after its `delayMs` pause. A failed POST is left out; the core
    /// judges a missing reply.
    static func send(_ requests: [RpcRequest], delayMs: UInt64, endpoint: RpcEndpoint) async throws -> [RpcResponse] {
        if delayMs > 0 { try await Task.sleep(for: .milliseconds(Int(clamping: delayMs))) }
        var replies: [RpcResponse] = []
        for request in requests {
            try Task.checkCancellation()
            let reply = await endpoint.exchange(id: request.id, body: request.body, bindsChain: false, write: false)
            if case let .rpc(id, body, _, _, _) = reply { replies.append(RpcResponse(id: id, body: body)) }
        }
        return replies
    }

    /// The balance route's fallback code, with reviewed copy in `FriendlyError`.
    static let unavailable = "shadow_account_balances_unavailable"

    /// The extension's text in a core refusal (`InvalidInput`), for `FriendlyError`.
    static func raw(_ error: Error) -> String? {
        if case let CoreError.InvalidInput(reason) = error { return reason }
        return nil
    }

    /// `#3`: a nonce as the extension labels a shadow account, in base 10.
    @MainActor
    static func label(_ nonce: String) -> String {
        "#" + (Strk20Activation.decimal(hex: nonce) ?? nonce)
    }

    /// The held balances on one line (`1.5 STRK, 2 ETH`), or the extension's "No tracked tokens".
    static func holdings(_ account: Strk20ShadowAccountEntry) -> String {
        account.balances.isEmpty
            ? DappCopy.shadowAccountsNothingHeld
            : account.balances.map { "\($0.formatted) \($0.symbol)" }.joined(separator: ", ")
    }

    /// Recorded nonces no anonymizer window can list (`#18446744073709551615`), or nil.
    @MainActor
    static func unlisted(_ balances: Strk20ShadowBalances) -> String? {
        guard !balances.unlisted.isEmpty else { return nil }
        let nonces = balances.unlisted.map { Strk20Activation.decimal(hex: $0) ?? $0 }.joined(separator: ", #")
        return DappCopy.shadowAccountsUnlisted.replacingOccurrences(of: "{nonces}", with: nonces)
    }
}

/// One shadow account's sweep (`prepareStrk20ShadowSweep`, the extension's `prepareShadowSweep`):
/// an `OPEN` transfer to this account per tracked token it holds, then a call-less shadow invoke
/// settling all of it back into private notes, always relayed (the fee comes from the private
/// balance). The core reads, quotes and freezes the review; Confirm proves and hands it to the
/// relay once. Leaving before Confirm cancels the sweep; from Confirm on the run outlives the
/// screen, as a private send's does (`Strk20Spend`).
@MainActor
@Observable
final class Strk20Sweep {
    enum Stage: Equatable {
        case proving
        /// The extension's review sentences, generated from its `strk20Review.*` copy.
        case review([String])
        case working
        case submitted(String)
        case failure(String, unknown: Bool)
    }

    private(set) var stage: Stage = .proving
    private let open: () throws -> Strk20ShadowSweepProtocol
    private let driver: Strk20ProofDriver
    private let tokens: [TokenInfo]
    private let swept: () async -> Void
    private var sweep: Strk20ShadowSweepProtocol?
    private var work: Task<Void, Never>?

    init(
        driver: Strk20ProofDriver,
        tokens: [TokenInfo],
        open: @escaping () throws -> Strk20ShadowSweepProtocol,
        swept: @escaping () async -> Void
    ) {
        self.driver = driver
        self.tokens = tokens
        self.open = open
        self.swept = swept
    }

    /// Reads, checks and quotes the sweep until its review, in a task `close` cancels.
    @discardableResult
    func begin() -> Task<Void, Never> {
        close()
        stage = .proving
        let run = Task { await review() }
        work = run
        return run
    }

    private func review() async {
        do {
            let opened = try open()
            sweep = opened
            switch try await driver.sweep(opened, from: try opened.start()) {
            case let .review(review):
                stage = .review(Self.lines(review, tokens: tokens))

            case let .failed(error):
                fail(error)

            default:
                fail(nil)
            }
        } catch is CancellationError {
            close()
        } catch let error as Strk20ProofError {
            fail(Strk20Activation.raw(error))
        } catch {
            fail(ShadowBalances.raw(error))
        }
    }

    /// "Confirm sweep": a no-op unless the review is on screen; the run then outlives the screen.
    @discardableResult
    func submit() -> Task<Void, Never>? {
        guard case .review = stage else { return nil }
        stage = .working
        let run = Task { await send() }
        work = run
        return run
    }

    private func send() async {
        guard let sweep else {
            fail(nil)
            return
        }
        self.sweep = nil
        do {
            let unixMs = UInt64(Date().timeIntervalSince1970 * Self.millisecondsPerSecond)
            switch try await driver.sweep(sweep, from: try sweep.confirm(unixMs: unixMs)) {
            case let .submitted(hash):
                stage = .submitted(hash)
                await swept()

            case .outcomeUnknown:
                let unknown = SendFailureText.message(SendFailure(code: .submissionIndeterminate, hash: nil))
                stage = .failure(unknown, unknown: true)

            case let .failed(error):
                fail(error)

            default:
                fail(nil)
            }
        } catch let error as Strk20ProofError {
            fail(Strk20Activation.raw(error))
        } catch {
            fail(nil)
        }
    }

    /// The screen left: cancels a review run and its sweep, never a confirmed one.
    func close() {
        if stage == .working { return }
        if case .submitted = stage { return }
        work?.cancel()
        work = nil
        _ = sweep?.cancel()
        sweep = nil
    }

    private func fail(_ raw: String?) {
        close()
        stage = .failure(FriendlyError.message(raw ?? Self.unavailable), unknown: false)
    }

    private static let millisecondsPerSecond: Double = 1_000
    /// The sweep route's fallback code, with reviewed copy in `FriendlyError`.
    static let unavailable = "shadow_account_sweep_unavailable"

    /// The extension's sweep review (`prepareShadowSweep`'s summaries), in its words: the sweep, the
    /// anonymizer, what settles, and the relay fee in the fee token's own units.
    static func lines(_ review: Strk20ShadowSweepReview, tokens: [TokenInfo]) -> [String] {
        [
            DappCopy.strk20ShadowSweep
                .replacingOccurrences(of: "{nonce}", with: review.nonce)
                .replacingOccurrences(of: "{origin}", with: review.origin),
            DappCopy.strk20ShadowAnonymizer.replacingOccurrences(of: "{address}", with: review.anonymizer),
            DappCopy.strk20ShadowSettles
                .replacingOccurrences(of: "{tokens}", with: review.tokens.joined(separator: ", ")),
            DappCopy.strk20PlanRelay.replacingOccurrences(of: "{fee}", with: fee(review.fee, tokens: tokens))
        ]
    }

    /// `1.5 STRK` for a known fee token; otherwise the raw amount and token address, which is all
    /// that can honestly be said (`strk20PlanText`).
    static func fee(_ fee: Strk20InvokeFee, tokens: [TokenInfo]) -> String {
        if let token = tokens.first(where: { Strk20Spend.same($0.address, fee.token) }),
           let amount = try? formatTokenAmount(raw: fee.amount, decimals: token.decimals, maxFraction: token.decimals) {
            return "\(amount) \(token.symbol)"
        }
        return DappCopy.strk20FeeRaw
            .replacingOccurrences(of: "{amount}", with: fee.amount)
            .replacingOccurrences(of: "{token}", with: fee.token)
    }
}
