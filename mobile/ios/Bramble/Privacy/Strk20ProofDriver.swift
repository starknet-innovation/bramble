import BrambleCore
import Foundation

/// Relays one `Strk20ProofSession` (registration or shield) until it hands back its review. The
/// core decides every step, URL and body; this host only moves bytes, as `PrivacyDriver` does for
/// the read, under the same viewing-key terms (docs/privacy.md §1.1): a `Post` body is sent
/// unread and unlogged, never redirected, and wiped as soon as the exchange ends.
///
/// Added host guarantees: a `Post` goes only to the bundled privacy gateway (the directory of the
/// network's discovery URL, `generated/privacy.json`), anything else is a transport failure and
/// nothing is sent; a request is abandoned at its step's `deadlineMs` (absolute on the core's
/// monotonic clock); and every RPC step of the flow uses `endpoint`, the one node that proved the
/// chain, which the review's send plan then reuses.
actor Strk20ProofDriver {
    let endpoint: RpcEndpoint
    private let privacy: PrivacyTransport
    private let clock: HostClock
    private let gateway: String?

    init(endpoint: RpcEndpoint, network: NetworkId, privacy: PrivacyTransport, clock: HostClock = DeviceClock()) {
        self.endpoint = endpoint
        self.privacy = privacy
        self.clock = clock
        gateway = privacyDiscoveryUrl(network: network).flatMap(Self.gateway)
    }

    /// Runs `session` to `review` or `shieldReview`. Throws the core's refusal; cancelling the
    /// task cancels the session, which releases its claim. `onProgress` sees each new phase.
    func prepare(
        _ session: Strk20ProofSessionProtocol,
        onProgress: @Sendable (Strk20Progress) async -> Void = { _ in /* No progress shown. */ }
    ) async throws -> Strk20ProofStep {
        var reply = PrivacyReply.start(nowMs: clock.monotonicMs())
        var shown: Strk20Progress?
        do {
            while true {
                try Task.checkCancellation()
                let step = try session.advance(reply: reply)
                if let progress = session.progress(), progress != shown {
                    shown = progress
                    await onProgress(progress)
                }
                switch step {
                case let .post(id, _, body, .sponsorQuote, _, _):
                    // Sponsored shield has no review yet: never ask the sponsor. A transport
                    // failure keeps the core on the self-paid route.
                    PrivacyDriver.wipe(body)
                    reply = .transportFailure(id: id, nowMs: clock.monotonicMs())

                case let .post(id, url, body, _, deadlineMs, maxResponseBytes):
                    reply = await post(id: id, url: url, body: body, deadline: deadlineMs, maxBytes: maxResponseBytes)

                case let .rpc(id, body, purpose, deadlineMs, _):
                    reply = await rpc(id: id, body: body, bindsChain: purpose == .chainId, deadline: deadlineMs)

                case let .wait(delayMs):
                    try await Task.sleep(for: .milliseconds(Int(clamping: delayMs)))
                    reply = .waitElapsed(nowMs: clock.monotonicMs())

                case .review, .shieldReview:
                    return step

                case .held, .callSetProved, .sponsoredShieldReview:
                    // Multisig and sponsored outcomes have no screen here: fail closed.
                    throw Strk20ProofError.Refused
                }
            }
        } catch {
            session.cancel()
            throw error
        }
    }

    /// One shield-plan check read, on the flow's endpoint.
    func check(id: UInt64, body: String, deadline: UInt64) async -> StepReply {
        guard remaining(deadline) > 0 else { return .transportFailure(id: id, nowMs: clock.monotonicMs()) }
        return await endpoint.exchange(id: id, body: body, bindsChain: false, write: false)
    }

    private func post(id: UInt64, url: String, body: Data, deadline: UInt64, maxBytes: UInt64) async -> PrivacyReply {
        defer { PrivacyDriver.wipe(body) }
        let left = remaining(deadline)
        guard left > 0, let target = URL(string: url), Self.allowed(target, gateway: gateway),
              let (status, data) = try? await privacy.post(body, to: target, deadlineMs: left, maxBytes: maxBytes)
        else { return .transportFailure(id: id, nowMs: clock.monotonicMs()) }
        return .http(id: id, status: UInt16(clamping: status), body: data, nowMs: clock.monotonicMs())
    }

    // ponytail: an RPC read is not cut off at its deadline, only judged late; the core refuses
    // any answer after it. Race the transport if a hung node ever matters.
    private func rpc(id: UInt64, body: String, bindsChain: Bool, deadline: UInt64) async -> PrivacyReply {
        guard remaining(deadline) > 0 else { return .transportFailure(id: id, nowMs: clock.monotonicMs()) }
        switch await endpoint.exchange(id: id, body: body, bindsChain: bindsChain, write: false) {
        case let .rpc(_, text, _):
            return .rpc(id: id, body: text, nowMs: clock.monotonicMs())

        default:
            return .transportFailure(id: id, nowMs: clock.monotonicMs())
        }
    }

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
              !url.pathComponents.contains("..") else { return false }
        return url.absoluteString.hasPrefix(gateway)
    }
}
