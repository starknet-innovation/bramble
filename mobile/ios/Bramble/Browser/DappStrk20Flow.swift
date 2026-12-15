import BrambleCore
import Foundation
import Observation

/// Drives one approved STRK20 card (`approve_strk20`, `advance_strk20`, `cancel_strk20`), twin of
/// Android's `DappStrk20Decisions`. Every proof, read and relay step goes through the single-signer
/// journeys' `Strk20ProofDriver` (docs/privacy-writes.md): a `Post` only inside the bundled
/// gateway, its body sent unread and wiped, every RPC on one node that proved the chain. A step on
/// another network than the card's is refused. A relay write (`invokeExecute`) or a registration's
/// broadcast is posted once in a task cancellation cannot reach, and its reply always goes back to
/// the core; from then on `close` cannot abandon it. The core owns every check, the viewing key
/// and the scope record; nothing here reads a body.
@MainActor
@Observable
final class DappStrk20Flow {
    /// Where an approved card stands while the browser drives it.
    enum Stage: Equatable {
        /// Proving, reading or relaying: no decision is open.
        case working
        /// A registration's exact transaction and fee, waiting for Confirm.
        case feeReview(TransferReview)
        /// A private invoke's relay fee withdrawal, waiting for Confirm.
        case invokeFee(Strk20InvokeFee)
        /// Refused after approval: the page has its answer.
        case failed
        /// The relay write may still land: the page has its refusal, the wallet its record.
        case unknown
    }

    /// The session's three STRK20 calls, apart so a test can script them without the core.
    struct Calls {
        let approve: (String, Double) -> DappStrk20Step
        let advance: (String, DappStrk20Reply) -> DappStrk20Step
        let cancel: (String) -> DappStrk20Step
    }

    /// A private-balance read's `Post` carries no deadline of its own: the read driver's 60 s.
    private static let readPostTimeoutMs: UInt64 = 60_000
    private static let millisecondsPerSecond = 1_000.0

    /// The approved card while it runs or shows its outcome; the core no longer lists it.
    private(set) var active: DappRequestSink.Card?
    private(set) var stage = Stage.working
    /// True from a write's dispatch until it settles: the run then outlives a page that leaves.
    private(set) var writing = false

    @ObservationIgnored private let calls: Calls
    @ObservationIgnored private let now: () -> Double
    @ObservationIgnored private let unixMs: () -> UInt64
    @ObservationIgnored private let driverFor: (NetworkId) -> Strk20ProofDriver
    /// The sink's `finish`, set once the sink exists.
    @ObservationIgnored var finish: ([DappSettled]) -> [DappRequestSink.Settled] = { _ in [] }
    @ObservationIgnored private var deliver: ([DappRequestSink.Settled]) -> Void = { _ in /* Set on approve. */ }
    @ObservationIgnored private var task: Task<Void, Never>?
    /// The flow's one driver: the registration's send rides the node its proof proved.
    @ObservationIgnored private var driver: Strk20ProofDriver?

    init(
        calls: Calls,
        now: @escaping () -> Double,
        driverFor: @escaping (NetworkId) -> Strk20ProofDriver,
        unixMs: @escaping () -> UInt64 = { UInt64(Date().timeIntervalSince1970 * DappStrk20Flow.millisecondsPerSecond) }
    ) {
        self.calls = calls
        self.now = now
        self.driverFor = driverFor
        self.unixMs = unixMs
    }

    /// The person approved `card`: runs it until a review or its outcome.
    func approve(_ card: DappRequestSink.Card, deliver: @escaping ([DappRequestSink.Settled]) -> Void) {
        guard active == nil, let network = DappStrk20Cards.network(card.kind) else { return }
        active = card
        stage = .working
        self.deliver = deliver
        let proof = driverFor(network)
        driver = proof
        let nowMs = now()
        task = Task { await run(card, network: network, driver: proof) { $0.approve(card.id, nowMs) } }
    }

    /// Confirm on the open fee review: the registration broadcasts, the invoke relays.
    func confirm() {
        let reply: DappStrk20Reply
        switch stage {
        case .feeReview:
            reply = .send(reply: .confirm)

        case .invokeFee:
            reply = .confirmInvoke(unixMs: unixMs())

        default:
            return
        }
        resume(reply)
    }

    /// Retry on a registration fee review whose estimate failed.
    func retryFee() {
        guard case .feeReview = stage else { return }
        resume(.send(reply: .retryEstimate))
    }

    /// Deny on a review, Close on an outcome, or the page left: cancels the core flow (113 to the
    /// page before anything was signed) unless a write is in flight, which keeps running.
    func close() {
        guard let card = active, !writing else { return }
        task?.cancel()
        if case let .settled(replies) = calls.cancel(card.id) { deliver(finish(replies)) }
        end()
    }

    /// Waits for the running step loop; for tests.
    func idle() async { await task?.value }

    private func resume(_ reply: DappStrk20Reply) {
        guard let card = active, let network = DappStrk20Cards.network(card.kind), let driver else { return }
        stage = .working
        task = Task { await run(card, network: network, driver: driver) { $0.advance(card.id, reply) } }
    }

    private func run(
        _ card: DappRequestSink.Card,
        network: NetworkId,
        driver: Strk20ProofDriver,
        first: (Calls) -> DappStrk20Step
    ) async {
        var step = first(calls)
        // The core claimed the card: refresh the sink's queue now, not at the outcome.
        _ = finish([])
        do {
            while let reply = try await reply(to: step, network: network, driver: driver) {
                // A closed flow (or a newer card) is not this loop's to drive any more.
                guard active?.id == card.id, !Task.isCancelled || writing else { return }
                step = calls.advance(card.id, reply)
            }
        } catch is CancellationError {
            // `close` already cancelled the core flow and answered the page.
        } catch {
            // A step this host will not answer: the core flow ends, and the page hears the refusal.
            if case let .settled(replies) = calls.cancel(card.id) { settle(replies, unknown: false) }
        }
    }

    /// The reply to `step`, or nil once it needs the person or has settled.
    private func reply(to step: DappStrk20Step, network: NetworkId, driver: Strk20ProofDriver) async throws
        -> DappStrk20Reply? {
        switch step {
        case let .read(other, read):
            guard other == network else { throw Strk20ProofError.Refused }
            try Task.checkCancellation()
            let deadline = await driver.now() + Self.readPostTimeoutMs
            return try await .privacy(reply: driver.answer(read, deadline: deadline))

        case let .prepare(other, proof):
            guard other == network else { throw Strk20ProofError.Refused }
            try Task.checkCancellation()
            guard let reply = try await driver.answer(proof) else { throw Strk20ProofError.Refused }
            return .privacy(reply: reply)

        case let .send(other, send):
            guard other == network else { throw Strk20ProofError.Refused }
            return try await .send(reply: self.send(send, endpoint: driver.endpoint))

        case let .invokeQuote(request):
            try Task.checkCancellation()
            return await .privacy(reply: post(request, driver: driver))

        case let .invokeExecute(request):
            writing = true
            // Handed off: an unstructured task does not inherit cancellation, so the write is never
            // aborted and its reply always reaches the core.
            return await .privacy(reply: Task { await self.post(request, driver: driver) }.value)

        case let .feeReview(review):
            stage = .feeReview(review)
            return nil

        case let .invokeFeeReview(fee):
            stage = .invokeFee(fee)
            return nil

        case let .settled(replies):
            settle(replies, unknown: false)
            return nil

        case let .invokeOutcomeUnknown(replies):
            settle(replies, unknown: true)
            return nil
        }
    }

    private func post(_ request: Strk20RelayRequest, driver: Strk20ProofDriver) async -> PrivacyReply {
        await driver.post(
            id: request.id,
            url: request.url,
            body: request.body,
            deadline: request.deadlineMs,
            maxBytes: request.maxResponseBytes
        )
    }

    /// One registration transaction step, on the proof's node; a write is posted once.
    private func send(_ step: SendStep, endpoint: RpcEndpoint) async throws -> StepReply {
        switch step {
        case let .rpc(id, body, purpose, isWrite):
            if isWrite {
                writing = true
                return await Task { await endpoint.exchange(id: id, body: body, purpose: purpose, write: true) }.value
            }
            try Task.checkCancellation()
            return await endpoint.exchange(id: id, body: body, purpose: purpose, write: false)

        case let .wait(delayMs):
            try await Task.sleep(for: .milliseconds(Int(delayMs)))
            return .waitElapsed

        default:
            // A Ledger account has no STRK20 lane: the core refuses it before any device step.
            throw Strk20ProofError.Refused
        }
    }

    private func settle(_ replies: [DappSettled], unknown: Bool) {
        deliver(finish(replies))
        writing = false
        if unknown {
            stage = .unknown
        } else if replies.contains(where: { if case .error = $0.reply { true } else { false } }) {
            stage = .failed
        } else {
            end()
        }
    }

    private func end() {
        active = nil
        task = nil
        driver = nil
        writing = false
        stage = .working
    }
}
