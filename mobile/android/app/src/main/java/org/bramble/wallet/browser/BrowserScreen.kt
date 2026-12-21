package org.bramble.wallet.browser

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.bramble.core.DappCard
import org.bramble.core.DappCard.Strk20Balances
import org.bramble.core.DappCard.Strk20Invoke
import org.bramble.core.DappCard.Strk20Notice
import org.bramble.core.DappCard.Strk20Register
import org.bramble.core.DappCard.Strk20ShadowCommitment
import org.bramble.core.NetworkId
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.nft.refreshNftGallery
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException

/** The injected script, copied from `mobile/web` into the app's assets at build time. */
private const val PROVIDER_ASSET = "bramble-provider.generated.js"

/** The `window` name `mobile-bridge.ts` posts to. */
private const val BRIDGE_NAME = "brambleBridge"

/** How often expired cards are settled. */
private const val TICK_MS = 1_000L

/** The feed check runs every 30 minutes. The core skips a fresh list. */
private const val FEED_INTERVAL_MS = 1_800_000L

/**
 * The in-app browser (P16), as iOS `BrowserView`: an address bar that opens `https` sites only,
 * over a WebView that injects the extension's provider at document start (the script itself does
 * nothing outside the top frame). It needs `androidx.webkit`'s origin-reporting message listener
 * and document-start scripts; without either, or without the script, it does not open. A site's
 * connection or signing request opens its card over it, and a page on the blocklist is never
 * loaded.
 */
@Composable
fun BrowserScreen(
    store: WalletStore,
    back: () -> Unit,
) {
    val context = LocalContext.current
    val script = remember { if (browserSupported()) providerScript(context) else null }
    var input by remember { mutableStateOf("") }
    var page by remember { mutableStateOf<String?>(null) }
    var invalid by remember { mutableStateOf(false) }
    // The blocklisted origin the last navigation was stopped at, until another page commits.
    var blockedSite by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val bridge =
        remember {
            BrowserBridge(store.dappRequests, store.network, scope, { blockedSite = it }) {
                input = it
                blockedSite = null
            }
        }
    bridge.shown = store.network
    LaunchedEffect(bridge) { bridge.run() }
    // This network's multisigs, for the presented-account choice, and a presented one's signers.
    LaunchedEffect(store.network) { refreshPresented(store) }
    Column(
        Modifier.fillMaxSize().padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        FlowHeader(DappCopy.browserTitle, back = back)
        AddressBar(input, { input = it }, invalid) {
            val url = DappOrigin.address(input)
            invalid = url == null
            if (url != null) page = url
        }
        PresentedAccountPicker(store, bridge.sink)
        blockedSite?.let { BlockedSitePanel(it, back) }
        val open = page
        if (script == null) {
            StatusLine(DappCopy.browserUnavailable, StatusTone.DANGER)
        } else if (open != null) {
            DappWebView(open, script, bridge, back)
        }
    }
    CardSheet(store, bridge, back)
}

/** The oldest card's sheet, sign or connect; only a decision closes it. Leave site denies and closes. */
@Composable
private fun CardSheet(
    store: WalletStore,
    bridge: BrowserBridge,
    back: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val sink = bridge.sink
    val card = sink.strk20.active ?: sink.invoking ?: sink.cards.firstOrNull() ?: return
    val leave = {
        bridge.deliver(sink.deny(card))
        back()
    }
    when (card.kind) {
        DappCard.Connect -> {
            ConnectSheet(store, sink, card, leave) { accountId ->
                if (accountId == null) {
                    bridge.deliver(sink.deny(card))
                } else {
                    bridge.deliver(sink.approve(card, accountId))
                    store.scheduleIdleLock()
                }
            }
        }

        is DappCard.SignTypedData -> {
            card.sign?.let { sign ->
                SignSheet(store, card, sign, leave) { approved ->
                    if (approved) {
                        scope.launch { bridge.deliver(sink.decisions.sign(card)) }
                    } else {
                        bridge.deliver(sink.deny(card))
                    }
                }
            }
        }

        is DappCard.SwitchChain, is DappCard.WatchAsset -> {
            AssetOrNetworkSheet(store, bridge, card, leave)
        }

        is DappCard.WatchNft -> {
            DappNftSheet(
                store,
                card,
                decline = { bridge.deliver(sink.deny(card)) },
                leave = leave,
            ) { accountId ->
                scope.launch {
                    val replies =
                        sink.nftWatch.approve(card, accountId) {
                            store.appScope.launch { store.refreshNftGallery(accountId) }
                        }
                    bridge.deliver(replies)
                }
            }
        }

        is DappCard.Invoke -> {
            DappInvokeSheet(store, bridge, card, card.kind, back)
        }

        is Strk20Register, is Strk20Balances, is Strk20ShadowCommitment, is Strk20Invoke, is Strk20Notice -> {
            DappStrk20Sheet(store, bridge, card, back)
        }
    }
}

/** The https-only address field; [open] runs on the keyboard's action. */
@Composable
private fun AddressBar(
    input: String,
    onInput: (String) -> Unit,
    invalid: Boolean,
    open: () -> Unit,
) = BrambleField(
    null,
    DappCopy.addressPlaceholder,
    input,
    onInput,
    kind = SecretKind.ADDRESS,
    invalid = invalid,
    hint = if (invalid) DappCopy.addressInvalid else null,
    onSubmit = open,
)

private fun browserSupported(): Boolean =
    WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

private fun providerScript(context: Context): String? =
    try {
        context.assets
            .open(PROVIDER_ASSET)
            .bufferedReader()
            .use { it.readText() }
    } catch (ignored: IOException) {
        null
    }

/** The WebView the browser shows at [url], wired to [bridge]; [gone] closes the browser. */
@Composable
private fun DappWebView(
    url: String,
    script: String,
    bridge: BrowserBridge,
    gone: () -> Unit,
) {
    AndroidView(
        factory = { bridge.attach(WebView(it), script, gone) },
        modifier = Modifier.fillMaxSize(),
        onRelease = bridge::detach,
        update = { view ->
            if (bridge.requested != url) {
                bridge.requested = url
                // `loadUrl` skips `shouldOverrideUrlLoading`, so the blocklist is checked here too.
                if (!bridge.stopsBlocked(url)) view.loadUrl(url)
            }
        },
    )
}

/**
 * Posts `accountsChanged` the way `inpage.ts` listens for it, only while the page is still at
 * [origin]. Both values go in as JSON literals, never as script text.
 */
private fun accountsChangedScript(
    origin: String,
    accounts: List<String>,
): String {
    val quoted = JSONObject.quote(origin)
    return """if (window.location.origin === $quoted) window.postMessage(""" +
        """{ target: "bramble:page", event: "accountsChanged", data: ${JSONArray(accounts)} }, $quoted);"""
}

/** A message's text, or null unless it is a string: `getData` throws for an array buffer. */
internal fun messageText(message: WebMessageCompat): String? =
    if (message.type == WebMessageCompat.TYPE_STRING) message.data else null

/** The request in [body] for [origin], or null unless it is a request the page's bridge sends. */
private fun readRequest(
    origin: String,
    body: String,
): DappRequest? {
    if (body.length > DappRequest.MAX_BODY_BYTES) return null
    val json = runCatching { JSONObject(body) }.getOrNull()
    return json?.let {
        val params = it.opt("params").takeUnless { value -> value == JSONObject.NULL }
        DappRequest.read(origin, body.toByteArray().size, it.opt("id"), it.opt("method"), params)
    }
}

/**
 * The native end of the page's bridge: it admits a message only from the main frame whose `https`
 * origin equals the committed page's ([DappOrigin.admit]), and only as text, hands it to the one
 * [DappRequestSink], and keeps the main frame on `https` and off the blocklist ([BrowserClient]). A refused message is
 * never answered. A held request's reply goes only to the page that asked: a new page drops every
 * held reply and denies its cards. `addJavascriptInterface` is never used: every frame gets it and
 * it carries no origin.
 */
internal class BrowserBridge(
    val sink: DappRequestSink,
    /** The network the browser shows, for a locked chain-id read. */
    var shown: NetworkId,
    private val scope: CoroutineScope,
    private val blocked: (String) -> Unit,
    private val committed: (String) -> Unit,
) : WebViewCompat.WebMessageListener {
    /** The URL last loaded from the address bar. */
    var requested: String? = null
    private var page: String? = null
    private var navigating = false
    private val held = mutableMapOf<ULong, JavaScriptReplyProxy>()
    private var view: WebView? = null

    /** Posts `accountsChanged` to this browser's page; set on the sink only while attached. */
    private val emit: (String, List<String>) -> Unit = { origin, accounts ->
        view?.evaluateJavascript(accountsChangedScript(origin, accounts), null)
    }

    /** Settles cards while the browser is open. A slow feed fetch cannot delay expiry. */
    suspend fun run() =
        coroutineScope {
            launch {
                while (isActive) {
                    sink.refreshPhishingFeed()
                    delay(FEED_INTERVAL_MS)
                }
            }
            while (isActive) {
                deliver(sink.settleExpired())
                delay(TICK_MS)
            }
        }

    /** Whether [url] is on the blocklist; if so, the browser is told and the address restored. */
    fun stopsBlocked(url: String): Boolean {
        val origin = DappOrigin.origin(url)?.takeIf(sink::isBlockedSite) ?: return false
        restoreAddress()
        blocked(origin)
        return true
    }

    /** Wires [view] to this bridge; [gone] closes the browser when the page's process dies. */
    fun attach(
        view: WebView,
        script: String,
        gone: () -> Unit,
    ): WebView {
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            safeBrowsingEnabled = true
            setSupportMultipleWindows(false)
        }
        view.webViewClient = BrowserClient(this, gone)
        this.view = view
        sink.page.emit = emit
        // Every origin may post: the host binds each message itself, and the script is inert outside
        // the top frame.
        WebViewCompat.addWebMessageListener(view, BRIDGE_NAME, setOf("*"), this)
        WebViewCompat.addDocumentStartJavaScript(view, script, setOf("*"))
        return view
    }

    /** Ends the page and clears what the web stored, so nothing outlives the screen. */
    fun detach(view: WebView) {
        newPage()
        this.view = null
        // The sink outlives the browser: drop this bridge's emitter so it does not hold the screen.
        if (sink.page.emit === emit) sink.page.emit = null
        WebViewCompat.removeWebMessageListener(view, BRIDGE_NAME)
        view.stopLoading()
        view.clearCache(true)
        view.destroy()
        CookieManager.getInstance().removeAllCookies(null)
        WebStorage.getInstance().deleteAllData()
    }

    /** A new document, or none: no held reply may reach it, and its cards are denied. */
    fun newPage() {
        navigating = true
        held.clear()
        sink.pageGone()
    }

    /**
     * The main frame committed [url]. WebView also reports same-document navigations here
     * (`pushState`, hash changes); only one after [newPage] is a new document.
     */
    fun commit(url: String?) {
        val newDocument = navigating
        navigating = false
        page = url
        sink.page.committed(DappOrigin.origin(url), newDocument)
        if (url != null) committed(url)
    }

    /** Puts the committed page back in the address bar after a navigation fails or is refused. */
    fun restoreAddress() {
        page?.let(committed)
    }

    /** A failed provisional navigation leaves the preceding document committed. */
    fun restoreAfterFailure() {
        navigating = false
        restoreAddress()
    }

    override fun onPostMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy,
    ) {
        if (navigating) return
        val origin = DappOrigin.admit(isMainFrame, sourceOrigin.toString(), page)
        val body = origin?.let { messageText(message) }
        val request = if (origin != null && body != null) readRequest(origin, body) else null
        when (val answer = request?.let { sink.answer(it, shown) }) {
            is DappRequestSink.Answer.Now -> {
                replyProxy.postMessage(answer.json)
            }

            is DappRequestSink.Answer.Held -> {
                held[answer.requestId] = replyProxy
                scope.launch { deliver(sink.readReply(answer.requestId)) }
            }

            null -> {
                // Unattributable request.
            }
        }
    }

    /** Posts each settled reply to the page still waiting on it: a card's decision, or an expiry. */
    fun deliver(settled: List<DappRequestSink.Settled>) {
        settled.forEach { held.remove(it.requestId)?.postMessage(it.json) }
    }
}

/**
 * The browser's navigation rules over [bridge]: the main frame stays on `https`, the address bar
 * shows the committed page again when a navigation fails or is refused, and a dead page process
 * closes the browser ([gone]), whose teardown denies the page's cards and clears its data.
 */
private class BrowserClient(
    private val bridge: BrowserBridge,
    private val gone: () -> Unit,
) : WebViewClient() {
    override fun onPageStarted(
        view: WebView,
        url: String?,
        favicon: Bitmap?,
    ) {
        bridge.newPage()
        stopsBlocked(view, url)
    }

    override fun doUpdateVisitedHistory(
        view: WebView,
        url: String?,
        isReload: Boolean,
    ) {
        if (!stopsBlocked(view, url)) bridge.commit(url)
    }

    /**
     * A main-frame POST never reaches [shouldOverrideUrlLoading], so a blocklisted page is also
     * stopped as it starts, and never committed as the page.
     */
    private fun stopsBlocked(
        view: WebView,
        url: String?,
    ): Boolean = (url != null && bridge.stopsBlocked(url)).also { if (it) view.stopLoading() }

    override fun shouldOverrideUrlLoading(
        view: WebView,
        request: WebResourceRequest,
    ): Boolean {
        val url = request.url.toString()
        return request.isForMainFrame && (bridge.stopsBlocked(url) || refusesInsecure(url))
    }

    /** A main-frame navigation off `https` is refused and the committed page shown again. */
    private fun refusesInsecure(url: String): Boolean {
        val refused = DappOrigin.origin(url) == null
        if (refused) bridge.restoreAddress()
        return refused
    }

    override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError,
    ) {
        if (request.isForMainFrame) bridge.restoreAfterFailure()
    }

    override fun onRenderProcessGone(
        view: WebView,
        detail: RenderProcessGoneDetail,
    ): Boolean {
        gone()
        return true
    }
}
