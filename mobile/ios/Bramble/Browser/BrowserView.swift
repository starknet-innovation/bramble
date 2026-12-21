import BrambleCore
import SwiftUI
import WebKit

/// The in-app browser (P16): an address bar that opens `https` sites only, over a `WKWebView` that
/// injects the extension's provider (`mobile/web/bramble-provider.generated.js`) at document start
/// in the main frame only. Nothing the web stores outlives the screen (a non-persistent data
/// store), and WebKit's fraudulent-website warning stays on. A site's connection or signing
/// request opens its card over it, and a page on the blocklist is never loaded.
struct BrowserView: View {
    /// The injected script, bundled from `mobile/web`. Without it the browser does not open.
    static let providerScript: String? = Bundle.main
        .url(forResource: "bramble-provider.generated", withExtension: "js")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    @Environment(WalletStore.self) private var store
    @State private var input = ""
    @State private var page: URL?
    @State private var invalid = false
    @State private var bridge: BrowserBridge?
    /// The blocklisted origin the last navigation was stopped at, until another page opens.
    @State private var blockedSite: String?
    let back: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Section.gap) {
            FlowHeader(title: DappCopy.browserTitle, back: back)
            BrambleField(
                placeholder: DappCopy.addressPlaceholder,
                text: $input,
                invalid: invalid,
                hint: invalid ? DappCopy.addressInvalid : nil
            )
            .keyboardType(.URL)
            .submitLabel(.go)
            .onSubmit(open)
            .accessibilityIdentifier("browser-address")
            if let blockedSite {
                BlockedSitePanel(origin: blockedSite, leave: back)
            }
            if let script = Self.providerScript {
                if let page, let bridge {
                    DappWebView(url: page, script: script, bridge: bridge)
                        .clipShape(FieldShape())
                }
            } else {
                StatusLine(text: DappCopy.browserUnavailable, tone: .danger)
            }
            Spacer(minLength: 0)
        }
        .padding(BrambleMetrics.Screen.shellPadding)
        .sheet(item: pendingCard) { card in
            SkinProvider {
                if let bridge {
                    approvalSheet(card, bridge: bridge)
                }
            }
            // A Ledger account's signature is asked for on top of the card that asked for it.
            .ledgerSigning()
            .environment(store)
            .interactiveDismissDisabled()
        }
        .onChange(of: store.network, initial: true) { bridge?.shown = store.network }
        .task {
            let started = BrowserBridge(sink: store.dappRequests, shown: store.network) { url in
                input = url.absoluteString
                blockedSite = nil
            } blocked: { origin in
                blockedSite = origin
            }
            bridge = started
            await started.run()
        }
    }

    /// The oldest card; only a decision closes its sheet.
    private var pendingCard: Binding<DappRequestSink.Card?> {
        Binding(
            get: { bridge?.sink.strk20.active ?? bridge?.sink.invoking ?? bridge?.sink.cards.first },
            set: { _ in /* Only a decision closes it. */ }
        )
    }

    @ViewBuilder
    private func approvalSheet(_ card: DappRequestSink.Card, bridge: BrowserBridge) -> some View {
        let leave = {
            bridge.deny(card)
            back()
        }
        switch card.kind {
        case .connect:
            ConnectSheet(card: card) { accountId in
                if let accountId {
                    bridge.approve(card, accountId: accountId)
                    store.scheduleIdleLock()
                } else {
                    bridge.deny(card)
                }
            } leave: { leave() }

        case .signTypedData:
            if let sign = card.sign {
                SignSheet(card: card, sign: sign) { approved in
                    if approved { Task { await bridge.sign(card) } } else { bridge.deny(card) }
                } leave: { leave() }
            }

        case .switchChain, .watchAsset:
            DappAssetOrNetworkSheet(
                card: card,
                decline: decline(card, bridge: bridge),
                leave: leave
            ) { decideAssetOrNetwork(card, bridge: bridge) }

        case let .watchNft(contract, network, tokenId, standard):
            DappNftSheet(
                card: card,
                contract: contract,
                network: network,
                tokenId: tokenId,
                standard: standard,
                decline: decline(card, bridge: bridge),
                leave: leave
            ) { accountId in
                Task {
                    let replies = await bridge.sink.watchNft(card, accountId: accountId) {
                        Task { await store.refreshNftGallery(accountId: accountId) }
                    }
                    bridge.deliver(replies)
                }
            }

        case .invoke:
            DappInvokeSheet(card: card, bridge: bridge, leave: back)

        case .strk20Register, .strk20Balances, .strk20ShadowCommitment, .strk20Invoke:
            DappStrk20Sheet(card: card, bridge: bridge, leave: back)

        case let .strk20Notice(kind):
            DappStrk20NoticeSheet(card: card, kind: kind, bridge: bridge)
        }
    }

    private func decline(_ card: DappRequestSink.Card, bridge: BrowserBridge) -> () -> Void {
        { bridge.deny(card) }
    }

    private func decideAssetOrNetwork(_ card: DappRequestSink.Card, bridge: BrowserBridge) {
        switch card.kind {
        case .switchChain:
            let replies = bridge.sink.switchChain(card) {
                Task { await store.refreshAfterDappSwitch() }
            }
            bridge.deliver(replies)

        case .watchAsset:
            bridge.deliver(bridge.sink.watchAsset(card, persist: store.portfolio.saveDappToken))
            Task { await store.portfolio.refresh(force: true) }

        default:
            break
        }
    }

    private func open() {
        let url = DappOrigin.address(input)
        invalid = url == nil
        if let url { page = url }
    }
}

/// The connection card (the extension's `approval-connect-card.ts`): the site, its warnings, the
/// account it would see, and Cancel before Connect. The core shares the active account, so
/// choosing another account switches to it first. A blocked site can only be cancelled. Leave site
/// cancels and closes the browser, so a site that keeps asking cannot hold the person on its card.
private struct ConnectSheet: View {
    // ponytail: the extension has no tap delay; 500 ms against a page timing a tap onto Connect.
    private static let armDelayMs = 500

    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @State private var armed = false
    let card: DappRequestSink.Card
    /// The account approved, or nil for Cancel.
    let decide: (String?) -> Void
    let leave: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Section.gap) {
                Eyebrow(text: DappCopy.connectTitle)
                Text(card.origin)
                    .brambleText(BrambleTypeScale.mono, weight: BrambleWeight.semibold, mono: true)
                    .accessibilityAddTraits(.isHeader)
                ForEach(card.warnings, id: \.self) { warning in
                    StatusLine(text: warning, tone: card.blocked ? .danger : .muted)
                }
                Text(DappCopy.connectAccount)
                    .brambleText(BrambleTypeScale.label, weight: BrambleWeight.semibold)
                    .foregroundStyle(skin.muted)
                if store.visibleRecords.isEmpty {
                    StatusLine(text: DappCopy.connectSelectAccount)
                }
                ForEach(store.visibleRecords, id: \.id) { record in accountRow(record) }
                StatusLine(text: DappCopy.connectShares)
                StatusLine(text: DappCopy.connectNoFee)
                HStack(spacing: BrambleSpace.sm) {
                    PillButton(DappCopy.connectCancel, kind: .secondary) { decide(nil) }
                    PillButton(DappCopy.connectAction, icon: .check) { decide(store.activeRecord?.id) }
                        .disabled(!armed || card.blocked || store.activeRecord == nil || store.busy)
                }
                PillButton(DappCopy.leaveSite, kind: .ghost, action: leave)
            }
            .padding(BrambleMetrics.Screen.shellPadding)
        }
        .background(skin.bg.ignoresSafeArea())
        .task(id: card.id) {
            armed = false
            try? await Task.sleep(for: .milliseconds(Self.armDelayMs))
            armed = true
        }
    }

    private func accountRow(_ record: AccountRecord) -> some View {
        let selected = record.id == store.activeRecord?.id
        return Button {
            if !selected { Task { await store.select(id: record.id) } }
        } label: {
            HStack(spacing: BrambleSpace.sm) {
                AccountAvatarView(address: record.address)
                VStack(alignment: .leading) {
                    Text(record.displayName)
                        .brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                        .lineLimit(1)
                    Text(record.shortAddress)
                        .brambleText(BrambleTypeScale.mono, mono: true)
                        .foregroundStyle(skin.muted)
                }
                Spacer(minLength: 0)
                if selected { BrambleIcon(.check).foregroundStyle(skin.accent) }
            }
            .padding(BrambleSpace.sm)
        }
        .buttonStyle(
            FillPressStyle(
                fill: selected ? skin.accentSoft : .clear,
                pressed: skin.softPress,
                shape: FieldShape(),
                scale: BramblePress.drawerRow
            )
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(record.displayName), \(record.shortAddress)")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// The `WKWebView` the browser shows, wired to `bridge`.
private struct DappWebView: UIViewRepresentable {
    let url: URL
    let script: String
    let bridge: BrowserBridge

    func makeCoordinator() -> BrowserBridge {
        bridge
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.isFraudulentWebsiteWarningEnabled = true
        let content = configuration.userContentController
        content.addUserScript(
            WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page)
        )
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: BrowserBridge.handlerName)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        context.coordinator.webView = webView
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if context.coordinator.requested != url {
            context.coordinator.requested = url
            webView.load(URLRequest(url: url))
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: BrowserBridge) {
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        webView.stopLoading()
        coordinator.release()
    }
}

/// The native end of the page's bridge: it admits a message only from the main frame whose
/// `https` origin equals the committed page's (`DappOrigin.admit`), hands it to the one
/// `DappRequestSink`, and keeps the main frame on `https` and off the blocklist. A refused message gets a bare error
/// that says nothing about why. A held request's reply goes only to the page that asked: a new
/// commit releases every held reply unanswered.
@MainActor
final class BrowserBridge: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    typealias Reply = @MainActor @Sendable (Any?, String?) -> Void

    /// The `window.webkit.messageHandlers` name `mobile-bridge.ts` posts to.
    static let handlerName = "bramble"
    private static let refused = "refused"
    /// Posts `accountsChanged` the way `inpage.ts` listens for it, and only while the page is still
    /// at the origin the list was read for.
    private static let tickSeconds = 1
    /// The feed check runs every 30 minutes. The core skips a fresh list.
    private static let feedIntervalSeconds = 1_800

    let sink: DappRequestSink
    /// The network the browser shows, for a locked chain-id read.
    var shown: NetworkId
    var requested: URL?
    weak var webView: WKWebView?
    private let committed: (URL) -> Void
    private let blocked: (String) -> Void
    private var page: URL?
    private var navigating = false
    private var held: [UInt64: Reply] = [:]

    init(
        sink: DappRequestSink,
        shown: NetworkId,
        committed: @escaping (URL) -> Void,
        blocked: @escaping (String) -> Void
    ) {
        self.sink = sink
        self.shown = shown
        self.committed = committed
        self.blocked = blocked
        super.init()
        sink.page.emit = { [weak self] origin, accounts in self?.emitAccounts(origin, accounts) }
    }

    /// Sends the page `accountsChanged`. Both values go in as JSON literals, never as script text.
    /// Plain `evaluateJavaScript`: `callAsyncJavaScript`'s Swift overlay links `libswiftWebKit`,
    /// which the iOS 18 runtime does not ship, and the app then fails to launch.
    private func emitAccounts(_ origin: String, _ accounts: [String]) {
        guard let data = try? JSONSerialization.data(withJSONObject: [origin, accounts]),
              let args = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript(Self.accountsChangedScript(args), completionHandler: nil)
    }

    /// Posts `accountsChanged` the way `inpage.ts` listens for it, only while the page is still at
    /// the origin the list was read for. `args` is the JSON array `[origin, accounts]`. Nothing the
    /// page can replace runs before the origin check: the values are read straight from the array
    /// literal's own elements, never through `Function.prototype.apply` or an iterator, so a later
    /// document at another origin cannot intercept the list.
    nonisolated static func accountsChangedScript(_ args: String) -> String {
        """
        (function (args) {
          var origin = args[0];
          if (window.location.origin === origin) {
            window.postMessage({ target: "bramble:page", event: "accountsChanged", data: args[1] }, origin);
          }
        })(\(args));
        """
    }

    /// Settles cards while the browser is open. A slow feed fetch cannot delay expiry.
    func run() async {
        async let feed: Void = refreshFeed()
        while !Task.isCancelled {
            deliver(sink.settleExpired())
            try? await Task.sleep(for: .seconds(Self.tickSeconds))
        }
        await feed
    }

    private func refreshFeed() async {
        while !Task.isCancelled {
            await sink.refreshPhishingFeed()
            try? await Task.sleep(for: .seconds(Self.feedIntervalSeconds))
        }
    }

    func approve(_ card: DappRequestSink.Card, accountId: String) {
        deliver(sink.approve(card, accountId: accountId))
    }

    func sign(_ card: DappRequestSink.Card) async {
        deliver(await sink.sign(card))
    }

    func deny(_ card: DappRequestSink.Card) {
        deliver(sink.deny(card))
    }

    /// The page is gone: its cards are denied, and every held reply is let go (WebKit needs each
    /// answered once).
    func release() {
        sink.pageGone()
        let replies = held.values
        held = [:]
        for reply in replies { reply(nil, Self.refused) }
    }

    func userContentController(
        _: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping Reply
    ) {
        let frame = message.frameInfo
        let source = frame.securityOrigin
        let frameOrigin = DappOrigin.origin(scheme: source.protocol, host: source.host, port: source.port)
        guard !navigating,
              let origin = DappOrigin.admit(isMainFrame: frame.isMainFrame, frameOrigin: frameOrigin, committed: page),
              let body = message.body as? String,
              let request = DappRequest.read(origin: origin, body: body)
        else {
            replyHandler(nil, Self.refused)
            return
        }
        switch sink.answer(request, shown: shown) {
        case let .now(json):
            replyHandler(json, nil)

        case let .held(requestId):
            held[requestId] = replyHandler
            Task { deliver(await sink.readReply(requestId)) }
        }
    }

    func webView(_: WKWebView, didStartProvisionalNavigation _: WKNavigation?) {
        navigating = true
        release()
    }

    func webView(_ webView: WKWebView, didCommit _: WKNavigation?) {
        release()
        navigating = false
        page = webView.url
        sink.page.committed(DappOrigin.origin(of: webView.url))
        if let url = webView.url { committed(url) }
    }

    func webView(
        _: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        let origin = DappOrigin.origin(of: navigationAction.request.url)
        let listed = mainFrame && origin.map(sink.isBlockedSite) == true
        let cancelled = mainFrame && (origin == nil || listed)
        if cancelled { restoreAddress() }
        if listed, let origin { blocked(origin) }
        decisionHandler(cancelled ? .cancel : .allow)
    }

    func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation?, withError _: Error) {
        navigating = false
        restoreAddress()
    }

    /// The page's process died: its cards and held replies go with it.
    func webViewWebContentProcessDidTerminate(_: WKWebView) {
        page = nil
        release()
    }

    /// Puts the committed page back in the address bar after a navigation fails or is refused.
    private func restoreAddress() {
        if let current = page { committed(current) }
    }

    func deliver(_ settled: [DappRequestSink.Settled]) {
        for item in settled {
            held.removeValue(forKey: item.requestId)?(item.json, nil)
        }
    }
}
