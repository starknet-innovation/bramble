import BrambleCore
import Foundation

/// Milliseconds in a second, for the wall clock the sponsor quote is answered with.
private let millisecondsPerSecond: Double = 1_000

/// Relays one `Strk20ProofSession` (registration or shield) until it hands back its review, or a
/// `Strk20SpendSession` (private send, unshield) through its review and relay (`spend`), or a
/// confirmed `Strk20SponsoredShieldPlan` through its relay (`sponsored`). The
/// core decides every step, URL and body; this host only moves bytes, as `PrivacyDriver` does for
/// the read, under the same viewing-key terms (docs/privacy.md §1.1): a `Post` body is sent
/// unread and unlogged, never redirected, and wiped as soon as the exchange ends.
///
/// Added host guarantees: a `Post` goes only to the bundled privacy gateway (the directory of the
/// network's discovery URL, `generated/privacy.json`), or, for the sponsor's quote and execute,
/// to the sponsor route on the gateway's host; anything else is a transport failure and nothing is sent; a request
/// is abandoned at its step's `deadlineMs` (absolute on the core's monotonic clock); and every RPC
/// step of the flow uses `endpoint`, the one node that proved the chain, which the review's send
/// plan then reuses.
actor Strk20ProofDriver {
    let endpoint: RpcEndpoint
    private let privacy: PrivacyTransport
    private let clock: HostClock
    /// Wall-clock Unix ms, only for the sponsor quote's validity window (the core judges the rest
    /// on `clock`).
    private let unixMs: @Sendable () -> UInt64
    private let gateway: String?
    private let http: PortfolioTransport

    init(
        endpoint: RpcEndpoint,
        network: NetworkId,
        privacy: PrivacyTransport,
        http: PortfolioTransport = BoundedHttp.shared,
        clock: HostClock = DeviceClock(),
        unixMs: @escaping @Sendable () -> UInt64 = { UInt64(Date().timeIntervalSince1970 * millisecondsPerSecond) }
    ) {
        self.endpoint = endpoint
        self.privacy = privacy
        self.http = http
        self.clock = clock
        self.unixMs = unixMs
        gateway = privacyDiscoveryUrl(network: network).flatMap(Self.gateway)
    }

    /// Runs `session` to `review`, `shieldReview` or `sponsoredShieldReview`. Throws the core's refusal; cancelling the
    /// task cancels the session, which releases its claim. `onProgress` sees each new phase.
    func prepare(
        _ session: Strk20ProofSessionProtocol,
        onProgress: @Sendable (Strk20Progress) async -> Void = { _ in /* No progress shown. */ }
    ) async throws -> Strk20ProofStep {
        var reply = PrivacyReply.start(nowMs: clock.monotonicMs())
        var shown: Strk20Progress?
        var quoted = false
        do {
            while true {
                try Task.checkCancellation()
                let step = try quoted ? session.answerSponsorQuote(reply: reply, unixMs: unixMs())
                    : session.advance(reply: reply)
                if let progress = session.progress(), progress != shown {
                    shown = progress
                    await onProgress(progress)
                }
                guard let next = try await answer(step) else { return step }
                reply = next
                if case .post(_, _, _, .sponsorQuote, _, _) = step { quoted = true } else { quoted = false }
            }
        } catch {
            session.cancel()
            throw error
        }
    }

    /// Runs a multisig registration or shield (`Strk20CallSetPreparation`) to `held` (the CallSet
    /// the co-owners sign first) or, once resumed with their signatures, `callSetProved` (the
    /// proof, kept by the core on this device). Any other terminal step is refused. Throws the
    /// core's refusal; cancelling the task, or any failure, cancels the preparation.
    func callSet(_ session: Strk20CallSetPreparationProtocol) async throws -> Strk20ProofStep {
        var reply = PrivacyReply.start(nowMs: clock.monotonicMs())
        do {
            while true {
                try Task.checkCancellation()
                let step = try session.advance(reply: reply)
                switch step {
                case .held, .callSetProved:
                    return step

                case .review, .shieldReview, .sponsoredShieldReview:
                    throw Strk20ProofError.Refused

                default:
                    guard let next = try await answer(step) else { throw Strk20ProofError.Refused }
                    reply = next
                }
            }
        } catch {
            session.cancel()
            throw error
        }
    }

    /// Relays a private send or unshield (`Strk20SpendSession`) from `first` until it needs the
    /// person (`review`) or ends (`submitted`, `outcomeUnknown`). Relay bodies go only inside the
    /// gateway, like a proof body, and are wiped; `relayExecute` is posted once and never retried,
    /// and any failure of it is the core's unknown outcome. Cancellation stops the loop only before
    /// that write: the execute post runs in its own task and its reply always goes back to the core.
    /// A throw cancels the session; if that abandons a dispatched write, the result is
    /// `outcomeUnknown`, never a refusal.
    func spend(_ session: Strk20SpendSessionProtocol, from first: Strk20SpendStep) async throws -> Strk20SpendStep {
        try await relay(from: first, advance: session.advance) { _ in session.cancel() }
    }

    /// A multisig's proved send or unshield (`Strk20RelaySubmission`), relayed as `spend` relays its
    /// last leg: the window reads on `endpoint`, then `relayExecute` once. The submission has no
    /// cancel; a throw after its write was handed off is `outcomeUnknown`.
    func submit(_ submission: Strk20RelaySubmissionProtocol) async throws -> Strk20SpendStep {
        let first = try submission.advance(reply: .start(nowMs: clock.monotonicMs()))
        return try await relay(from: first, advance: submission.advance) { posted in posted }
    }

    /// Checks a held relay proof's window (`Strk20ProofRefresh`): true while it can still be sent.
    /// Throws the core's `heldProofExpired` once it was forgotten.
    func refresh(_ check: Strk20ProofRefreshProtocol) async throws -> Bool {
        var step = try check.advance(reply: .start(nowMs: clock.monotonicMs()))
        while let current = step {
            try Task.checkCancellation()
            guard let reply = try await answer(current) else { throw Strk20ProofError.Refused }
            step = try check.advance(reply: reply)
        }
        return true
    }

    /// The relay loop from `first`. On a throw, `abandoned` is told whether the write was posted and
    /// answers whether that leaves its outcome unknown.
    private func relay(
        from first: Strk20SpendStep,
        advance: (PrivacyReply) throws -> Strk20SpendStep,
        abandoned: (_ posted: Bool) -> Bool
    ) async throws -> Strk20SpendStep {
        var step = first
        var posted = false
        do {
            while true {
                let reply: PrivacyReply
                switch step {
                case .review, .submitted, .outcomeUnknown:
                    return step

                case let .proof(proof):
                    try Task.checkCancellation()
                    guard let next = try await answer(proof) else { throw Strk20ProofError.Refused }
                    reply = next

                case let .balanceRead(read, deadlineMs):
                    try Task.checkCancellation()
                    reply = try await answer(read, deadline: deadlineMs)

                case let .price(id, url, deadlineMs, maxResponseBytes):
                    try Task.checkCancellation()
                    reply = await get(id: id, url: url, deadline: deadlineMs, maxBytes: maxResponseBytes)

                case let .relayQuote(id, url, body, deadlineMs, maxResponseBytes):
                    try Task.checkCancellation()
                    reply = await post(id: id, url: url, body: body, deadline: deadlineMs, maxBytes: maxResponseBytes)

                case let .relayExecute(id, url, body, deadlineMs, maxResponseBytes):
                    // Handed off: an unstructured task does not inherit cancellation, so the write
                    // is never aborted and its reply always reaches the core, which settles it.
                    posted = true
                    reply = await Task {
                        await self.post(id: id, url: url, body: body, deadline: deadlineMs, maxBytes: maxResponseBytes)
                    }.value
                }
                step = try advance(reply)
            }
        } catch {
            // A cancel that abandons a dispatched relay write is an unknown outcome, never a refusal.
            if abandoned(posted) { return .outcomeUnknown }
            throw error
        }
    }

    /// Relays a shadow account sweep (`Strk20ShadowSweep`) from `first` until it needs the person
    /// (`review`) or ends, under `spend`'s terms: the shadow read and the private-balance read on
    /// `endpoint`, relay bodies only inside the gateway, `relayExecute` posted once in a task
    /// cancellation cannot reach. A throw cancels the sweep; one that abandons a dispatched write
    /// is `outcomeUnknown`, never a refusal.
    func sweep(_ sweep: Strk20ShadowSweepProtocol, from first: Strk20ShadowSweepStep) async throws
        -> Strk20ShadowSweepStep {
        var step = first
        do {
            while true {
                let reply: PrivacyReply
                switch step {
                case .review, .submitted, .outcomeUnknown, .failed:
                    return step

                case let .shadowRead(requests, delayMs):
                    try Task.checkCancellation()
                    let replies = try await ShadowBalances.send(requests, delayMs: delayMs, endpoint: endpoint)
                    step = try sweep.answerShadowRead(responses: replies)
                    continue

                case let .balanceRead(read, deadlineMs):
                    try Task.checkCancellation()
                    reply = try await answer(read, deadline: deadlineMs)

                case let .prepare(proof):
                    try Task.checkCancellation()
                    guard let next = try await answer(proof) else { throw Strk20ProofError.Refused }
                    reply = next

                case let .relayQuote(request):
                    try Task.checkCancellation()
                    reply = await relay(request)

                case let .relayExecute(request):
                    reply = await Task { await self.relay(request) }.value
                }
                step = try sweep.advance(reply: reply)
            }
        } catch {
            if sweep.cancel() { return .outcomeUnknown }
            throw error
        }
    }

    private func relay(_ request: Strk20RelayRequest) async -> PrivacyReply {
        await post(
            id: request.id,
            url: request.url,
            body: request.body,
            deadline: request.deadlineMs,
            maxBytes: request.maxResponseBytes
        )
    }

    /// Relays a confirmed sponsored shield from `first` (`plan.advance(.confirm)`) until it ends
    /// (`submitted`, `outcomeUnknown`). Checks run on `endpoint`; `execute` is posted once to the
    /// sponsor and never retried, in its own task so cancellation cannot abort it, and its reply
    /// always goes back to the core. A throw cancels the plan; the core keeps a handed-off write
    /// in its maturity journal. A throw after `execute` was posted may already be on chain, so it
    /// ends as `outcomeUnknown`, never a refusal.
    func sponsored(
        _ plan: Strk20SponsoredShieldPlanProtocol,
        from first: Strk20SponsoredShieldStep
    ) async throws -> Strk20SponsoredShieldStep {
        var step = first
        var posted = false
        do {
            while true {
                let reply: Strk20SponsoredShieldReply
                switch step {
                case .submitted, .outcomeUnknown:
                    return step

                case let .check(.rpc(id, body, _, deadlineMs, _)):
                    let answer = await rpc(id: id, body: body, bindsChain: false, deadline: deadlineMs)
                    if case let .rpc(id, text, _) = answer {
                        reply = .rpc(id: id, body: text)
                    } else {
                        reply = .transportFailure(id: id)
                    }

                case .check:
                    throw Strk20ProofError.Refused

                case let .execute(id, url, body, deadlineMs, maxResponseBytes):
                    posted = true
                    let answer = await Task {
                        await self.post(
                            id: id,
                            url: url,
                            body: body,
                            deadline: deadlineMs,
                            maxBytes: maxResponseBytes,
                            sponsor: true
                        )
                    }.value
                    if case let .http(id, status, body, _) = answer {
                        reply = .http(id: id, status: status, body: body)
                    } else {
                        reply = .transportFailure(id: id)
                    }
                }
                step = try plan.advance(reply: reply)
            }
        } catch {
            plan.cancel()
            if posted { return .outcomeUnknown }
            throw error
        }
    }

    /// The reply to one proof step; nil for a review, which is the caller's.
    func answer(_ step: Strk20ProofStep) async throws -> PrivacyReply? {
        switch step {
        case let .post(id, url, body, .sponsorQuote, deadlineMs, maxResponseBytes):
            // Any failure here is the core's self-paid route, decided before review.
            return await post(
                id: id, url: url, body: body, deadline: deadlineMs, maxBytes: maxResponseBytes, sponsor: true
            )

        case let .post(id, url, body, _, deadlineMs, maxResponseBytes):
            return await post(id: id, url: url, body: body, deadline: deadlineMs, maxBytes: maxResponseBytes)

        case let .rpc(id, body, purpose, deadlineMs, _):
            return await rpc(id: id, body: body, bindsChain: purpose == .chainId, deadline: deadlineMs)

        case let .wait(delayMs):
            return try await wait(delayMs)

        case .review, .shieldReview, .sponsoredShieldReview:
            return nil

        case .held, .callSetProved:
            // A multisig outcome ends only `callSet`; anywhere else, fail closed.
            throw Strk20ProofError.Refused
        }
    }

    /// The reply to one step of a private-balance read (a spend's, a site's disclosure), under `deadline`.
    func answer(_ step: PrivacyStep, deadline: UInt64) async throws -> PrivacyReply {
        switch step {
        case let .post(id, url, body, _):
            await post(id: id, url: url, body: body, deadline: deadline, maxBytes: maxPrivacyResponseBytes())

        case let .rpc(id, body, purpose):
            await rpc(id: id, body: body, bindsChain: purpose == .chainId, deadline: deadline)

        case let .wait(delayMs):
            try await wait(UInt64(delayMs))

        case .finished, .failed:
            // The session never hands a finished read to the host.
            throw Strk20ProofError.Refused
        }
    }

    private func wait(_ delayMs: UInt64) async throws -> PrivacyReply {
        try await Task.sleep(for: .milliseconds(Int(clamping: delayMs)))
        return .waitElapsed(nowMs: clock.monotonicMs())
    }

    /// The independent price GET the core asked for (no secret in it), bounded like a portfolio read.
    private func get(id: UInt64, url: String, deadline: UInt64, maxBytes: UInt64) async -> PrivacyReply {
        let left = remaining(deadline)
        guard left > 0 else { return .transportFailure(id: id, nowMs: clock.monotonicMs()) }
        let outcome = await http.perform(HttpRequest(
            method: .get, url: url, headers: [], body: nil, maxBodyBytes: maxBytes, deadlineMs: left
        ))
        guard outcome.status != 0, let body = outcome.body else {
            return .transportFailure(id: id, nowMs: clock.monotonicMs())
        }
        return .http(id: id, status: outcome.status, body: body, nowMs: clock.monotonicMs())
    }

    /// One shield-plan check read, on the flow's endpoint.
    func check(id: UInt64, body: String, deadline: UInt64) async -> StepReply {
        guard remaining(deadline) > 0 else { return .transportFailure(id: id, nowMs: clock.monotonicMs()) }
        return await endpoint.exchange(id: id, body: body, bindsChain: false, write: false)
    }

    /// One `Post` within the gateway (or, with `sponsor`, on its host), wiping `body` afterwards.
    func post(
        id: UInt64, url: String, body: Data, deadline: UInt64, maxBytes: UInt64, sponsor: Bool = false
    ) async -> PrivacyReply {
        defer { PrivacyDriver.wipe(body) }
        let left = remaining(deadline)
        guard left > 0, let target = URL(string: url),
              sponsor ? Self.sponsorAllowed(target, gateway: gateway) : Self.allowed(target, gateway: gateway),
              let (status, data) = try? await privacy.post(body, to: target, deadlineMs: left, maxBytes: maxBytes)
        else { return .transportFailure(id: id, nowMs: clock.monotonicMs()) }
        return .http(id: id, status: UInt16(clamping: status), body: data, nowMs: clock.monotonicMs())
    }

    // ponytail: an RPC read is not cut off at its deadline, only judged late; the core refuses
    // any answer after it. Race the transport if a hung node ever matters.
    private func rpc(id: UInt64, body: String, bindsChain: Bool, deadline: UInt64) async -> PrivacyReply {
        guard remaining(deadline) > 0 else { return .transportFailure(id: id, nowMs: clock.monotonicMs()) }
        switch await endpoint.exchange(id: id, body: body, bindsChain: bindsChain, write: false) {
        case let .rpc(_, text, _, _, _):
            return .rpc(id: id, body: text, nowMs: clock.monotonicMs())

        default:
            return .transportFailure(id: id, nowMs: clock.monotonicMs())
        }
    }

    /// The core's monotonic clock this driver judges deadlines on.
    func now() -> UInt64 { clock.monotonicMs() }

    private func remaining(_ deadline: UInt64) -> UInt64 {
        let now = clock.monotonicMs()
        return deadline > now ? deadline - now : 0
    }

    /// The gateway a discovery URL lives in: everything up to and including its last `/`.
    static func gateway(_ discovery: String) -> String? {
        guard let url = URL(string: discovery), url.scheme == "https", url.host != nil,
              let slash = discovery.lastIndex(of: "/") else { return nil }
        return String(discovery[...slash])
    }

    /// Whether a proof step may post to `url`: HTTPS, inside the bundled gateway, no tricks
    /// (credentials, a query, or a `..` segment).
    static func allowed(_ url: URL, gateway: String?) -> Bool {
        guard let gateway, url.scheme == "https", url.user == nil, url.password == nil, url.query == nil,
              url.fragment == nil, !url.pathComponents.contains("..") else { return false }
        return url.absoluteString.hasPrefix(gateway)
    }

    /// Whether the sponsor's quote or execute may post to `url`: the same rules, under the sponsor
    /// route on the gateway's host (a sibling of the gateway directory; wallet-core `SPONSOR_URL`).
    /// Neither body carries the viewing key.
    static func sponsorAllowed(_ url: URL, gateway: String?) -> Bool {
        guard let gateway, let host = URL(string: gateway)?.host else { return false }
        return allowed(url, gateway: "https://\(host)/api/sponsored-shield/")
    }
}
