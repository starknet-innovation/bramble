import BrambleCore
import Foundation

/// Relays one `TransferPlan`'s steps over a transport. The plan decides every step; the driver
/// only chooses the endpoint, sleeps for `Wait`, and hands replies back.
///
/// Host-side guarantees the core cannot see (mobile/docs/transactions.md §3, "Endpoint binding"):
/// the first `ChainId` step picks the first endpoint that proves the plan's chain, and every later
/// step of the plan goes to that same endpoint, with no failover; a write is sent exactly once,
/// never retried, never redirected. The reads the plan offers ahead (`readAhead`) are posted beside
/// its step, to that endpoint only.
///
/// A Ledger account's plan asks for its device (`Device`, `DeviceRetry`): the driver relays each
/// APDU through `signer` and, after a refusal, asks the person to try again or cancel. A cancel
/// closes the plan. The device link closes whenever `run` returns.
actor SendDriver {
    let plan: TransferPlan
    private let endpoint: RpcEndpoint
    private let signer: (any DeviceSigning)?
    private let account: AccountRecord?

    /// `signer` nil signs on the app's Bluetooth Ledger (`LedgerSigner.shared`) when the plan asks.
    /// `account` is the record the caller built `plan` for, shown on the Ledger sheet as the
    /// signer; nil shows none. Never pass any other record.
    init(
        plan: TransferPlan,
        network: NetworkInfo,
        transport: RpcTransport,
        account: AccountRecord? = nil,
        signer: (any DeviceSigning)? = nil
    ) {
        let bound = RpcEndpoint(network: network, transport: transport)
        self.init(plan: plan, endpoint: bound, account: account, signer: signer)
    }

    /// Relays `plan` over an endpoint an earlier plan of the same flow bound (a STRK20 proof,
    /// then its send), so the whole flow stays on the one node that proved the chain.
    init(plan: TransferPlan, endpoint: RpcEndpoint, account: AccountRecord? = nil, signer: (any DeviceSigning)? = nil) {
        self.plan = plan
        self.endpoint = endpoint
        self.account = account
        self.signer = signer
    }

    /// Lets a review retry probe the endpoints again. Refused once a write has been sent.
    func releaseEndpoint() async {
        await endpoint.release()
    }

    /// One read for a flow riding this plan's bound endpoint (the sponsored deploy's class reads):
    /// the reply body, or "" when the endpoint did not answer, so the caller's core decides.
    func read(id: UInt64, body: String) async -> String {
        let reply = await endpoint.exchange(id: id, body: body, bindsChain: false, write: false)
        guard case let .rpc(_, text, _, _, _) = reply else { return "" }
        return text
    }

    /// Advances the plan from `reply` until it needs the user (`Review`, `Broadcast`, `Finished`,
    /// `Failed`). Device steps are answered on the Ledger; a cancel there is `Failed` as
    /// `signingFailed`, the plan closed. `onStep` sees every RPC step before it is sent, so the UI
    /// can follow progress.
    func run(
        from initial: StepReply,
        onStep: @Sendable (SendStep) async -> Void = { _ in /* No progress to follow. */ }
    ) async throws -> SendStep {
        var device: (any DeviceSigning)?
        do {
            let step = try await relay(from: initial, onStep: onStep) { device = $0 }
            await device?.finish()
            return step
        } catch {
            await device?.finish()
            throw error
        }
    }

    private func relay(
        from initial: StepReply,
        onStep: @Sendable (SendStep) async -> Void,
        using: (any DeviceSigning) -> Void
    ) async throws -> SendStep {
        var reply = initial
        var reads: [RpcResponse] = []
        while true {
            let step = try plan.advanceWith(reply: reply, reads: reads)
            reads = []
            switch step {
            case let .rpc(id, body, purpose, isWrite):
                await onStep(step)
                if isWrite {
                    reply = await endpoint.exchange(id: id, body: body, purpose: purpose, write: true)
                } else {
                    let ahead = plan.readAhead()
                    (reply, reads) = await endpoint.read(id: id, body: body, purpose: purpose, ahead: ahead)
                }

            case let .wait(delayMs):
                try await Task.sleep(for: .milliseconds(Int(delayMs)))
                reply = .waitElapsed

            case let .device(apdu, _, _, _):
                let ledger = await deviceSigner()
                using(ledger)
                guard let answer = await ledger.exchange(apdu, for: account) else { return cancelled() }
                reply = answer

            case let .deviceRetry(reason):
                let ledger = await deviceSigner()
                using(ledger)
                guard await ledger.refused(reason, for: account) else { return cancelled() }
                reply = .retryDevice

            default:
                return step
            }
        }
    }
}

extension SendDriver {
    private func deviceSigner() async -> any DeviceSigning {
        if let signer { return signer }
        return await MainActor.run { LedgerSigner.shared }
    }

    /// The person cancelled on the device sheet: the plan closes with nothing signed.
    private func cancelled() -> SendStep {
        plan.cancel()
        return .failed(failure: SendFailure(code: .signingFailed, hash: nil))
    }
}

/// One plan's endpoint binding, shared by every sans-IO plan the core hands out (`SendDriver`,
/// `MultisigTxDriver`): the first `ChainId` step binds the first endpoint that proves the chain,
/// every later step of the plan goes to that endpoint with no failover, and a write is sent
/// exactly once, never retried, never redirected.
actor RpcEndpoint {
    /// Milliseconds per second, for the host clock the plan reads.
    private static let millisecondsPerSecond: Double = 1_000

    private let urls: [URL]
    private let network: NetworkId
    private let transport: RpcTransport
    private(set) var endpoint: URL?
    private(set) var writesSent = 0

    init(network: NetworkInfo, transport: RpcTransport) {
        self.urls = network.rpcUrls.compactMap(URL.init(string:))
        self.network = network.network
        self.transport = transport
    }

    /// Lets a retry probe the endpoints again. Refused once a write has been sent.
    func release() {
        if writesSent == 0 { endpoint = nil }
    }

    private func now() -> UInt64 { UInt64(Date().timeIntervalSince1970 * Self.millisecondsPerSecond) }

    /// Sends one step and returns the reply the plan reads. A write's non-200 HTTP reply goes back as
    /// `rpc` with its `status` and `url`, so the core can tell a gateway refusal or a 429 (nothing
    /// sent) from a lost reply; every other failure is a `transportFailure`.
    func exchange(id: UInt64, body: String, purpose: RpcPurpose, write: Bool) async -> StepReply {
        await exchange(id: id, body: body, bindsChain: purpose == .chainId, write: write)
    }

    /// `exchange` for a plan with its own purpose vocabulary (a STRK20 proof or shield plan):
    /// `bindsChain` marks its chain-id step.
    func exchange(id: UInt64, body: String, bindsChain: Bool, write: Bool) async -> StepReply {
        if endpoint == nil, bindsChain, !write {
            return await bind(id: id, body: body, ahead: []).reply
        }
        // A status-only plan (activity refresh) has no ChainId step of its own: prove an
        // endpoint first with a chain probe of the driver's own. Never for a write.
        if endpoint == nil, !write { await probe() }
        guard let endpoint else { return .transportFailure(id: id, nowMs: now()) }
        if write { writesSent += 1 }
        do {
            let text = try await transport.post(body, to: endpoint, write: write)
            return .rpc(id: id, body: text, nowMs: now())
        } catch let RpcTransportFailure.refusedWrite(status, text) where write {
            return .rpc(id: id, body: text, nowMs: now(), status: status, url: endpoint.absoluteString)
        } catch {
            return .transportFailure(id: id, nowMs: now())
        }
    }

    /// `exchange` for a read, posting the plan's `ahead` reads beside it to the same endpoint. One
    /// that failed is left out, so the plan asks for it again. While no endpoint has proved the
    /// chain they go beside each candidate's chain read, and only the proven one's are used.
    func read(
        id: UInt64,
        body: String,
        purpose: RpcPurpose,
        ahead: [RpcRequest]
    ) async -> (reply: StepReply, reads: [RpcResponse]) {
        if endpoint == nil, purpose == .chainId { return await bind(id: id, body: body, ahead: ahead) }
        guard let endpoint else {
            return (await exchange(id: id, body: body, purpose: purpose, write: false), [])
        }
        async let reads = answers(to: ahead, from: endpoint)
        let reply = await exchange(id: id, body: body, purpose: purpose, write: false)
        return (reply, await reads)
    }

    /// The replies to `requests` that `url` gave in full, posted at the same time.
    private func answers(to requests: [RpcRequest], from url: URL) async -> [RpcResponse] {
        await withTaskGroup(of: RpcResponse?.self) { group in
            for request in requests {
                group.addTask { [transport] in
                    let body = try? await transport.post(request.body, to: url, write: false)
                    return body.map { RpcResponse(id: request.id, body: $0) }
                }
            }
            var answers: [RpcResponse] = []
            for await case let answer? in group { answers.append(answer) }
            return answers
        }
    }

    private func probe() async {
        for url in urls {
            guard let text = try? await transport.post(rpcChainIdRequest(id: 0), to: url, write: false),
                  (try? rpcVerifyChainId(body: text, id: 0, network: network)) == true else { continue }
            endpoint = url
            return
        }
    }

    /// Picks the first endpoint that proves the chain, as the extension's `selectWriteProvider`.
    private func bind(
        id: UInt64,
        body: String,
        ahead: [RpcRequest]
    ) async -> (reply: StepReply, reads: [RpcResponse]) {
        var mismatch: String?
        for url in urls {
            async let reads = answers(to: ahead, from: url)
            guard let text = try? await transport.post(body, to: url, write: false) else { continue }
            if (try? rpcVerifyChainId(body: text, id: id, network: network)) == true {
                endpoint = url
                return (.rpc(id: id, body: text, nowMs: now()), await reads)
            }
            mismatch = mismatch ?? text
        }
        if let mismatch { return (.rpc(id: id, body: mismatch, nowMs: now()), []) }
        return (.transportFailure(id: id, nowMs: now()), [])
    }
}
