import BrambleCore
import Foundation
import Observation

/// Where every admitted dapp request lands (P16), and the only code that calls wallet-core's
/// `DappSession`, so nothing outside this class names its shapes: the browser sees reply JSON and
/// `Card`s.
///
/// Core owns the queue, grants, reviews and signing. This sink tracks the requesting document,
/// runs the reads core asks for, and converts settled replies to page JSON.
@MainActor
@Observable
final class DappRequestSink {
    /// A core approval with its site warnings rendered as copy.
    struct Card: Identifiable, Equatable {
        let id: String
        let origin: String
        /// A blocked site's card can only be denied.
        let blocked: Bool
        let warnings: [String]
        let kind: DappCard
        var sign: SignRequest? { DappRequestSink.signRequest(kind) }
    }

    /// What a typed-data card asks to sign, as the core reviewed it. `document` is the exact JSON
    /// the core hashes (it refuses any value the hash would not cover), indented for reading.
    struct SignRequest: Equatable {
        /// The account the core reviewed it for and signs with; approval echoes it back.
        let accountId: String
        let address: String
        /// `"<primaryType> · <domain.name>"`.
        let summary: String
        let document: String
        /// A SNIP-9 outside execution's calls, empty for any other document.
        let calls: [String]
        /// The review's flags in the extension's words.
        let risks: [String]
        /// A SNIP-9 outside execution: its signature lets the site submit the calls later.
        let outsideExecution: Bool
        /// It pays or approves a lookalike of a trusted address: it can only be denied.
        let poisoned: Bool
    }

    /// What the page gets for a request: a reply now, or a card to wait on.
    enum Answer: Equatable {
        case now(String)
        case held(UInt64)
    }

    /// A held request's reply, by the number `answer` gave it.
    struct Settled: Equatable {
        let requestId: UInt64
        let json: String
    }

    private static let httpOK: UInt16 = 200
    private static let unknownError = (code: 163, message: "The wallet request failed")
    private static let millisecondsPerSecond = 1_000.0
    private static let userRefused = (code: 113, message: "The user refused the operation")
    /// The extension's `SURFACE_COOLDOWN_MS` (`approval-surface.ts`): after the person cancels a
    /// site's card, that site's next card-raising request is refused without a card for this long,
    /// so a page cannot put a card straight back.
    static let surfaceCooldownMs = 1_000.0
    /// Methods that can raise a card.
    private static let cardMethods: Set<String> = [
        "wallet_requestAccounts", "mc_requestAccounts", "wallet_signTypedData",
        "wallet_switchStarknetChain", "wallet_watchAsset", "wallet_addInvokeTransaction", "mc_strk20Register",
        "wallet_strk20Balances", "wallet_strk20InvokeTransaction", "wallet_strk20ShadowAccountCommitment"
    ]

    /// The cards waiting, oldest first.
    private(set) var cards: [Card] = []
    private(set) var invoking: Card?
    /// True while a confirmed plan is submitting, so a page that leaves cannot close its receipt.
    var submitting = false
    /// The account sites see (`readPresented`): the active one, a saved multisig, or none.
    private(set) var presented = Presented.active
    @ObservationIgnored let tokens: TokenPreferences
    /// The approved STRK20 card's flow (`DappStrk20Flow`).
    @ObservationIgnored let strk20: DappStrk20Flow
    /// The STRK20 writes this build offers (`PrivacyWrites`); a card needing another is declined.
    @ObservationIgnored private let writes: () -> PrivacyCapabilities
    @ObservationIgnored private let session: DappSession
    @ObservationIgnored let core: WalletCore
    @ObservationIgnored let rpc: RpcTransport
    /// The Ledger a Ledger account signs on; nil is the app's Bluetooth one (`LedgerSigner.shared`).
    @ObservationIgnored private let signer: (any DeviceSigning)?
    @ObservationIgnored private let http: PortfolioTransport
    @ObservationIgnored private let now: () -> Double
    @ObservationIgnored private var pageIds: [UInt64: String] = [:]
    @ObservationIgnored private var reads: [UInt64: (NetworkId, [RpcRequest])] = [:]
    @ObservationIgnored private var lastRequestId: UInt64 = 0
    /// When the person last cancelled each site's card.
    @ObservationIgnored private var deniedAt: [String: Double] = [:]
    /// The card being signed: the core no longer lists it, but it stays first (and its sheet up,
    /// under the Ledger's) until the signature settles, and a second Sign does nothing.
    @ObservationIgnored private var signing: Card?
    /// The device the card being signed is on, once it asked for one.
    @ObservationIgnored private var ledger: (any DeviceSigning)?
    /// The open page's origin and the accounts it was last given; its `refresh` is the one entry
    /// point for `accountsChanged`. Its re-read takes a request number like any other request.
    @ObservationIgnored let page = DappPageAccounts()
    /// Held account requests, whose settled result gives the page its accounts.
    @ObservationIgnored private var accountRequests: Set<UInt64> = []

    init(
        core: WalletCore,
        tokens: TokenPreferences = TokenPreferences(persisted: nil),
        rpc: RpcTransport = RpcTransports.launch,
        signer: (any DeviceSigning)? = nil,
        http: PortfolioTransport = BoundedHttp.shared,
        privacy: PrivacyTransport? = nil,
        writes: @escaping () -> PrivacyCapabilities = { PrivacyWrites.capabilities },
        now: @escaping () -> Double = { Date().timeIntervalSince1970 * DappRequestSink.millisecondsPerSecond }
    ) {
        self.tokens = tokens
        let dapp = DappSession(wallet: core, tokens: tokens)
        session = dapp
        self.writes = writes
        strk20 = Self.strk20Flow(dapp, core: core, rpc: rpc, privacy: privacy, now: now)
        self.core = core
        self.rpc = rpc
        self.signer = signer
        self.http = http
        self.now = now
        strk20.finish = { [weak self] in self?.finish($0) ?? [] }
        readPresented()
        page.read = { [weak self] origin, shown in
            guard let self else { return nil }
            lastRequestId += 1
            let reply = try? session.request(
                origin: origin,
                method: "wallet_requestAccounts",
                params: DappPageAccounts.silentParams,
                shown: shown,
                requestId: lastRequestId
            )
            guard case let .result(json)? = reply else { return nil }
            return json
        }
    }

    /// Answers `request`; `shown` is the network the browser shows, which answers a locked chain-id
    /// read only. A held request settles later through `approve`, `deny` or `settleExpired`.
    func answer(_ request: DappRequest, shown: NetworkId) -> Answer {
        if Self.cardMethods.contains(request.method), let denied = deniedAt[request.origin],
           now() - denied < Self.surfaceCooldownMs {
            return .now(Self.json(id: request.id, error: Self.userRefused))
        }
        lastRequestId += 1
        let requestId = lastRequestId
        let reply: DappReply
        do {
            reply = try session.request(
                origin: request.origin,
                method: request.method,
                params: request.params,
                shown: shown,
                requestId: requestId
            )
        } catch {
            return .now(Self.json(id: request.id, error: Self.unknownError))
        }
        let gives = DappPageAccounts.methods.contains(request.method)
        switch reply {
        case .pending:
            pageIds[requestId] = request.id
            if gives { accountRequests.insert(requestId) }
            reload()
            if let refused = refuseUnshown(requestId) { return .now(refused) }
            return .held(requestId)

        case let .read(network, requests):
            pageIds[requestId] = request.id
            reads[requestId] = (network, requests)
            return .held(requestId)

        case .result, .error:
            if gives, case let .result(json) = reply { page.gave(json) }
            return .now(Self.json(id: request.id, reply: reply))
        }
    }

    /// Waits for a core-directed read after the bridge has registered its reply handler.
    func readReply(_ requestId: UInt64) async -> [Settled] {
        let id = requestId
        guard let (network, requests) = reads.removeValue(forKey: id) else { return [] }
        let endpoints = PortfolioEndpoints(transport: http)
        let responses = await endpoints.firstAnswer(on: endpointNetwork(network, wallet: core)) { url in
            await endpoints.send(requests, to: url).map { reply in
                RpcResponse(id: reply.id, body: reply.status == Self.httpOK ? reply.body ?? "" : "")
            }
        }
        guard !Task.isCancelled, let pageId = pageIds[id] else { return [] }
        switch session.answerRead(requestId: id, responses: responses ?? []) {
        case .pending:
            reload()
            return []

        case let reply:
            pageIds[id] = nil
            reload()
            return [Settled(requestId: id, json: Self.json(id: pageId, reply: reply))]
        }
    }

    /// Applies the core's network decision and refreshes the queue, including reconnect cards.
    func switchChain(_ card: Card, onSuccess: (() -> Void)? = nil) -> [Settled] {
        let replies = session.approveSwitchChain(approvalId: card.id, nowMs: now())
        if replies.contains(where: { $0.reply == .result(json: "true") }) { onSuccess?() }
        return finish(replies)
    }

    /// Tracks the reviewed token through the shared preferences and saves before replying.
    func watchAsset(_ card: Card, persist: () -> Void) -> [Settled] {
        let replies = session.approveWatchAsset(approvalId: card.id, nowMs: now())
        if case .watchAsset(_, false) = card.kind, replies.contains(where: { $0.reply == .result(json: "true") }) {
            persist()
        }
        return finish(replies)
    }

    /// Starts the reviewed batch; the plan still needs a fee review and a separate confirmation.
    /// A multisig's card keeps its sheet whatever the core answers, so its outcome is shown.
    func invoke(_ card: Card, feeBalance: String?) -> DappInvokeStart {
        let start = session.approveInvoke(approvalId: card.id, feeBalance: feeBalance, nowMs: now())
        if case .plan = start { invoking = card } else if Self.multisigThreshold(card.kind) != nil { invoking = card }
        reload()
        return start
    }

    /// Settles the page after the transfer plan accepts or closes.
    func settleInvoke(_ card: Card) -> [Settled] {
        finish(session.settleInvoke(approvalId: card.id))
    }

    /// Dismisses the invoke review or its receipt so the next queued card can open.
    func closeInvoke() { invoking = nil }

    /// The person approved connection `card`, sharing `accountId`, which must be the active account.
    func approve(_ card: Card, accountId: String) -> [Settled] {
        finish(session.approveConnect(approvalId: card.id, reviewedAccountId: accountId, nowMs: now()))
    }

    /// The person approved signing `card` with the account it was reviewed for. A Ready or Braavos
    /// account's live state is read first, each read posted to one endpoint that proved the card's
    /// chain (a failed post is passed on empty, which the core refuses); the core then signs or
    /// refuses. A Ledger account signs on its device through the same sheet a send uses, with the
    /// account the card was reviewed for as the signer; the person's cancel there refuses the page.
    /// Every APDU comes from the core and goes back to it unread.
    func sign(_ card: Card) async -> [Settled] {
        guard let sign = card.sign, signing == nil else { return [] }
        signing = card
        let account = try? core.allAccountRecords().first { $0.id == sign.accountId }
        var endpoint: RpcEndpoint?
        var step = session.approveSignTypedData(approvalId: card.id, reviewedAccountId: sign.accountId, nowMs: now())
        while true {
            switch step {
            case let .read(network, id, body):
                let bound = endpoint ?? RpcEndpoint(network: endpointNetwork(network, wallet: core), transport: rpc)
                endpoint = bound
                // No purpose comes with the read, so the endpoint proves the chain with its own probe.
                let reply = await bound.exchange(id: id, body: body, purpose: .accountSigner, write: false)
                guard case let .rpc(_, text, _, _, _) = reply else {
                    step = session.answerSignRead(approvalId: card.id, id: id, body: "")
                    continue
                }
                step = session.answerSignRead(approvalId: card.id, id: id, body: text)

            case let .device(apdu):
                let device = ledger ?? signer ?? LedgerSigner.shared
                ledger = device
                switch await device.exchange(apdu, for: account) {
                case let .device(reply)?:
                    step = session.answerSignDevice(approvalId: card.id, reply: reply)

                case let .deviceFailure(failure)?:
                    step = session.signDeviceTransportFailure(approvalId: card.id, failure: failure)

                default:
                    // Cancelled on the sheet (or the wallet locked).
                    step = session.cancelSignDevice(approvalId: card.id)
                }

            case let .deviceRetry(reason):
                let device = ledger ?? signer ?? LedgerSigner.shared
                ledger = device
                step = await device.refused(reason, for: account)
                    ? session.retrySignDevice(approvalId: card.id)
                    : session.cancelSignDevice(approvalId: card.id)

            case let .settled(settled):
                // A page that left mid-signature already closed this signature; a newer card's
                // signature and sheet are not this loop's to end.
                if signing?.id == card.id {
                    ledger?.finish()
                    ledger = nil
                    signing = nil
                }
                return finish(settled)
            }
        }
    }

    /// Every site the person connected, for Settings › Connected sites. Throws the core's error.
    func connectedSites() throws -> [ConnectedSite] {
        try session.connectedSites()
    }

    /// Disconnects `accountId` from `origin`, or the whole site when nil, and returns the list
    /// after it; then the open page hears `accountsChanged` if it lost accounts it was given.
    func revoke(origin: String, accountId: String?, shown: NetworkId) throws -> [ConnectedSite] {
        // The vault half commits before the multisig side file, so the page is re-read even when
        // the revoke throws.
        defer { page.refresh(shown: shown) }
        return try session.revokeOrigin(origin: origin, accountId: accountId)
    }

    /// Whether the blocklist refuses `origin`, so the browser can stop a listed page before it loads.
    func isBlockedSite(_ origin: String) -> Bool {
        session.isBlockedSite(origin: origin)
    }

    /// The person declined `card`.
    func deny(_ card: Card) -> [Settled] {
        deniedAt[card.origin] = now()
        return finish(session.deny(approvalId: card.id, nowMs: now()))
    }

    /// Cards declined on arrival: a STRK20 card needing a write this build does not offer.
    /// Returns this request's answer if refused.
    private func refuseUnshown(_ requestId: UInt64) -> String? {
        let settled = cards.filter { Self.isUnshown($0.kind, writes: writes) }
            .flatMap { finish(session.deny(approvalId: $0.id, nowMs: now())) }
        return settled.first { $0.requestId == requestId }?.json
    }

    nonisolated static func isUnshown(_ kind: DappCard, writes: () -> PrivacyCapabilities) -> Bool {
        switch kind {
        case .strk20Register, .strk20Balances, .strk20ShadowCommitment, .strk20Invoke:
            DappStrk20Cards.needsAbsentWrite(kind, writes: writes())

        default:
            false
        }
    }

    /// Requests whose cards expired, answered as declined. Call it on a timer.
    func settleExpired() -> [Settled] {
        finish(session.settleExpired())
    }

    /// Loads the cached phishing list and fetches a fresh one when it is due.
    func refreshPhishingFeed() async {
        guard let request = session.refreshPhishingFeed(nowMs: now()) else { return }
        let outcome = await http.perform(request)
        session.answerPhishingFeed(outcome: outcome, nowMs: now())
        reload()
    }

    /// The page that asked is gone (a new commit, or the screen closed): its requests are withdrawn,
    /// and a card no request waits on any more goes with them, so a stale card can never be approved.
    func pageGone() {
        session.withdraw(requestIds: Array(pageIds.keys))
        // Core can queue a reconnect with no waiting request. This browser has only one page.
        let nowMs = now()
        for approval in session.pendingApprovals(nowMs: nowMs) {
            _ = session.deny(approvalId: approval.approvalId, nowMs: nowMs)
        }
        // A submitting plan keeps its sheet, so the person still sees the receipt or the unknown status.
        if !submitting { invoking = nil }
        // A STRK20 write in flight keeps running and its sheet stays; anything else is cancelled.
        strk20.close()
        // A signature in progress is dropped by the core; its Ledger sheet closes with the page, and
        // the signer cancels its pending connect and device waits, so the old loop settles as refused.
        signing = nil
        ledger?.finish()
        ledger = nil
        reads.removeAll()
        pageIds.removeAll()
        accountRequests.removeAll()
        reload()
    }

    func finish(_ settled: [DappSettled]) -> [Settled] {
        reload()
        return settled.compactMap { item in
            guard let id = pageIds.removeValue(forKey: item.requestId) else { return nil }
            if accountRequests.remove(item.requestId) != nil, case let .result(json) = item.reply { page.gave(json) }
            return Settled(requestId: item.requestId, json: Self.json(id: id, reply: item.reply))
        }
    }

    private func reload() {
        let pending = session.pendingApprovals(nowMs: now()).filter { $0.approvalId != signing?.id }
        cards = (signing.map { [$0] } ?? []) + pending.map { approval in
            Card(
                id: approval.approvalId,
                origin: approval.origin,
                blocked: approval.blocked,
                warnings: approval.warnings.map(Self.copy),
                kind: approval.card
            )
        }
    }
}

/// A presented multisig's reads of the session (`DappRequestSink+Multisig`), kept in this file
/// for its private state.
extension DappRequestSink {
    /// A threshold-above-1 card after its authority `read` ran: the proposal to run, or the refusal.
    func proposeInvoke(_ card: Card, read: MultisigAuthorityRead) -> DappInvokeStart {
        session.proposeInvoke(approvalId: card.id, read: read)
    }

    /// Re-reads which account sites see. A selection file that exists but cannot be opened is
    /// `.unreadable`: sites then see no account until the person clears it (`present(nil)`).
    func readPresented() {
        do {
            presented = try core.selectedMultisig().map(Presented.multisig) ?? .active
        } catch CoreError.Storage {
            presented = .unreadable
        } catch {
            // Locked: sites see nothing anyway, and the core refuses them on its own.
            presented = .active
        }
    }
}

extension DappRequestSink {
    nonisolated private static func signRequest(_ card: DappCard) -> SignRequest? {
        // ponytail: the card's decoded `domain`/`message` rows are not shown; the sheet shows the
        // exact document. Rendering them is a sign-sheet redesign, not part of the v0.11.0 bump.
        guard case let .signTypedData(accountId, address, _, summary, json, _, _, outsideExecution, calls, flags) = card
        else { return nil }
        return SignRequest(
            accountId: accountId,
            address: address,
            summary: summary,
            document: indented(json),
            calls: calls,
            risks: flags.map(\.message),
            outsideExecution: outsideExecution,
            poisoned: flags.contains { $0.code == .addressPoisoning }
        )
    }

    /// The page's `{ id, result | error }`. `id` is a validated UUID and `result` the core's JSON,
    /// so both go in as they are.
    static func json(id: String, reply: DappReply) -> String {
        switch reply {
        case let .result(json):
            #"{"id":"\#(id)","result":\#(json)}"#

        case let .error(code, message, data):
            json(id: id, error: (Int(code), message), data: data)

        case .pending, .read:
            json(id: id, error: unknownError)
        }
    }

    private static func json(id: String, error: (code: Int, message: String), data: String? = nil) -> String {
        var object: [String: Any] = ["code": error.code, "message": error.message]
        if let data { object["data"] = data }
        let encoded = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
        return #"{"error":\#(String(decoding: encoded, as: UTF8.self)),"id":"\#(id)"}"#
    }
}

extension DappRequestSink {
    /// Runs the core's NFT watch for the account displayed on the card. The task belongs to
    /// the browser, since the card disappears as soon as the ownership read starts.
    func watchNft(_ card: Card, accountId: String, onSaved: () -> Void) async -> [Settled] {
        let endpoints = PortfolioEndpoints(transport: http)
        var cursor: NftWatchEndpoint?
        var step = session.approveWatchNft(approvalId: card.id, reviewedAccountId: accountId, nowMs: now())
        reload()
        while case let .read(network, call, nextEndpoint) = step {
            var endpoint = cursor ?? NftWatchEndpoint(urls: endpointNetwork(network, wallet: core).rpcUrls)
            if nextEndpoint { endpoint.advance() }
            let reply = await endpoint.send(call, network: network, via: endpoints)
            cursor = endpoint
            step = session.answerWatchNftRead(approvalId: card.id, reply: reply, hasNextEndpoint: endpoint.hasNext)
        }
        guard case let .settled(settled) = step else { return settleExpired() }
        if settled.contains(where: { $0.reply == .result(json: "true") }) { onSaved() }
        return finish(settled) + settleExpired()
    }
}
