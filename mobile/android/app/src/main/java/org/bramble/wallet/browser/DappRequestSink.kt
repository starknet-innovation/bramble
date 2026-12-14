package org.bramble.wallet.browser

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.bramble.core.CoreException
import org.bramble.core.DappCard
import org.bramble.core.DappReply
import org.bramble.core.DappSession
import org.bramble.core.DappSettled
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.RiskFlagCode
import org.bramble.core.RpcResponse
import org.bramble.core.SiteWarning
import org.bramble.core.TokenPreferences
import org.bramble.core.WalletCore
import org.bramble.core.rpcLimits
import org.bramble.wallet.RpcClient
import org.bramble.wallet.RpcPost
import org.bramble.wallet.endpointNetwork
import org.bramble.wallet.ledger.DeviceSigning
import org.bramble.wallet.ledger.LedgerSigner
import org.bramble.wallet.portfolio.BoundedHttp
import org.bramble.wallet.portfolio.PortfolioReads
import org.bramble.wallet.portfolio.PortfolioTransport
import org.bramble.wallet.privacy.PrivacyWrites
import org.json.JSONObject
import java.net.HttpURLConnection.HTTP_OK

/**
 * Where every admitted dapp request lands (P16), and the only code that calls wallet-core's
 * `DappSession`, as iOS `DappRequestSink`, so nothing outside this class names its shapes: the
 * browser sees reply JSON and [Card]s.
 *
 * Core owns the queue, grants, reviews and signing. The sink tracks the requesting document,
 * runs the reads core asks for, and converts settled replies to page JSON. Main thread only.
 */
class DappRequestSink(
    private val core: WalletCore,
    internal val tokens: TokenPreferences = TokenPreferences(null),
    rpc: RpcPost = RpcClient.https,
    /** The Ledger a Ledger account signs on; null is the app's Bluetooth one ([LedgerSigner.shared]). */
    signer: DeviceSigning? = null,
    private val http: PortfolioTransport = BoundedHttp,
    private val now: () -> Double = { System.currentTimeMillis().toDouble() },
) {
    /**
     * A core approval with its site warnings rendered as copy.
     *
     * @property id The core approval ID to echo on decision.
     * @property origin The verified browser origin.
     * @property blocked Whether the request may only be denied.
     * @property warnings The site's warnings shown in the card.
     * @property kind Core's reviewed payload.
     */
    data class Card(
        val id: String,
        val origin: String,
        val blocked: Boolean,
        val warnings: List<String>,
        val kind: DappCard,
    ) {
        /** The typed-data review when this is a signature request. */
        val sign: SignRequest? get() = signRequest(kind)
    }

    /**
     * What a typed-data card asks to sign, as the core reviewed it: the [accountId] it signs with
     * (approval echoes it back) and its [address], the [summary] (`"<primaryType> · <domain.name>"`),
     * the [document] the core hashes (it refuses any value the hash would not cover) indented for
     * reading, an outside execution's [calls], the review's [risks] in the extension's words,
     * whether it pays or approves a lookalike ([poisoned]: it can only be denied), and whether it
     * is a SNIP-9 [outsideExecution], whose signature lets the site submit the calls later.
     */
    data class SignRequest(
        val accountId: String,
        val address: String,
        val summary: String,
        val document: String,
        val calls: List<String>,
        val risks: List<String>,
        val poisoned: Boolean,
        val outsideExecution: Boolean,
    )

    /** What the page gets for a request: a reply now, or a card to wait on. */
    sealed interface Answer {
        /** The reply [json] to post now. */
        data class Now(
            val json: String,
        ) : Answer

        /** Held under [requestId] until the card is decided or expires. */
        data class Held(
            val requestId: ULong,
        ) : Answer
    }

    /** A held request's reply [json], by the [requestId] [answer] gave it. */
    data class Settled(
        val requestId: ULong,
        val json: String,
    )

    private val session = DappSession(core, tokens)
    private val pageIds = mutableMapOf<ULong, String>()

    private val reads = mutableMapOf<ULong, DappReply.Read>()
    private val endpoints = PortfolioReads(http, rpcLimits())

    /** When the person last cancelled each site's card. */
    private val deniedAt = mutableMapOf<String, Double>()
    private var lastRequestId: ULong = 0u

    /** Held account requests, whose settled result gives the page its accounts. */
    private val accountRequests = mutableSetOf<ULong>()

    /**
     * The open page's origin and the accounts it was last given; its `refresh` is the one entry
     * point for `accountsChanged`. Its re-read takes a request number like any other request.
     */
    internal val page =
        DappPageAccounts { origin, shown ->
            lastRequestId += 1u
            val reply =
                try {
                    session.request(origin, ACCOUNTS_METHOD, DappPageAccounts.SILENT_PARAMS, shown, lastRequestId)
                } catch (ignored: CoreException) {
                    null
                }
            (reply as? DappReply.Result)?.let { DappPageAccounts.addresses(it.json) }
        }

    /** The cards waiting, oldest first. */
    var cards by mutableStateOf(emptyList<Card>())
        private set

    /** Settings › Connected sites over this session; a revoke then tells the open page. */
    internal val sites = DappSiteGrants(session, page)
    internal val decisions = DappDecisions(session, core, rpc, now, ::finish, ::reload, signer = signer)
    internal val strk20 = dappStrk20Decisions(session, core, rpc, now, ::finish)
    internal val nftWatch = NftWatchDecision(session, core, endpoints, now, ::finish, ::reload)
    internal val invoking: Card? get() = decisions.invoking

    /**
     * Answers [request]; [shown] is the network the browser shows, which answers a locked chain-id
     * read only. A held request settles later through [approve], [deny] or [settleExpired].
     */
    fun answer(
        request: DappRequest,
        shown: NetworkId,
    ): Answer {
        val cooling = deniedAt[request.origin]?.let { now() - it < SURFACE_COOLDOWN_MS } == true
        if (cooling && request.method in CARD_METHODS) {
            return Answer.Now(errorJson(request.id, USER_REFUSED, USER_REFUSED_MESSAGE, null))
        }
        lastRequestId += 1u
        val requestId = lastRequestId
        val reply =
            try {
                session.request(request.origin, request.method, request.params, shown, requestId)
            } catch (ignored: CoreException) {
                null
            }
        val gives = request.method in DappPageAccounts.METHODS
        return when (reply) {
            null -> {
                Answer.Now(errorJson(request.id, UNKNOWN_ERROR, UNKNOWN_ERROR_MESSAGE, null))
            }

            is DappReply.Pending -> {
                pageIds[requestId] = request.id
                if (gives) accountRequests += requestId
                reload()
                // Cards with no screen yet are declined on arrival, never shown (see [isUnshown]).
                cards
                    .filter { isUnshown(it.kind) }
                    .flatMap { finish(session.deny(it.id, now())) }
                    .firstOrNull { it.requestId == requestId }
                    ?.let { Answer.Now(it.json) } ?: Answer.Held(requestId)
            }

            is DappReply.Read -> {
                pageIds[requestId] = request.id
                reads[requestId] = reply
                Answer.Held(requestId)
            }

            is DappReply.Result -> {
                if (gives) page.gave(DappPageAccounts.addresses(reply.json))
                Answer.Now(json(request.id, reply))
            }

            is DappReply.Error -> {
                Answer.Now(json(request.id, reply))
            }
        }
    }

    /** Runs a core-directed read after the bridge has registered its reply proxy. */
    suspend fun readReply(id: ULong): List<Settled> {
        val read = reads.remove(id) ?: return emptyList()
        val responses =
            endpoints
                .firstAnswer(endpointNetwork(read.network, core)) { url ->
                    endpoints.sendAll(read.requests, url).map { response ->
                        RpcResponse(
                            response.id,
                            if (response.status ==
                                HTTP_OK.toUShort()
                            ) {
                                response.body.orEmpty()
                            } else {
                                ""
                            },
                        )
                    }
                }.orEmpty()
        return pageIds[id]
            ?.let { pageId ->
                val reply = session.answerRead(id, responses)
                reload()
                if (reply is DappReply.Pending) {
                    emptyList()
                } else {
                    pageIds.remove(id)
                    listOf(Settled(id, json(pageId, reply)))
                }
            }.orEmpty()
    }

    /** The person approved connection [card], sharing [accountId], which must be the active account. */
    fun approve(
        card: Card,
        accountId: String,
    ): List<Settled> = finish(session.approveConnect(card.id, accountId, now()))

    /** Whether the blocklist refuses [origin], so the browser can stop a listed page before it loads. */
    fun isBlockedSite(origin: String): Boolean = session.isBlockedSite(origin)

    /** The person declined [card]. */
    fun deny(card: Card): List<Settled> {
        deniedAt[card.origin] = now()
        return finish(session.deny(card.id, now()))
    }

    /** Requests whose cards expired, answered as declined. Call it on a timer. */
    fun settleExpired(): List<Settled> = finish(session.settleExpired())

    /** Loads the cached phishing list and fetches a fresh one when it is due. */
    suspend fun refreshPhishingFeed() {
        val request = session.refreshPhishingFeed(now()) ?: return
        session.answerPhishingFeed(http.perform(request), now())
        reload()
    }

    /**
     * The page that asked is gone (a new page, or the screen closed): its requests are withdrawn, and
     * a card no request waits on any more goes with them, so a stale card can never be approved.
     */
    fun pageGone() {
        session.withdraw(pageIds.keys.toList())
        // Core can queue a reconnect with no waiting request. This browser has only one page.
        val nowMs = now()
        session.pendingApprovals(nowMs).forEach { session.deny(it.approvalId, nowMs) }
        reads.clear()
        // A submitting plan keeps its sheet, so the person still sees the receipt or the unknown status.
        if (!decisions.submitting) decisions.closeInvoke()
        // A STRK20 write in flight keeps running and its sheet stays; anything else is cancelled.
        strk20.close()
        decisions.closeSigning()
        pageIds.clear()
        accountRequests.clear()
        reload()
    }

    private fun finish(settled: List<DappSettled>): List<Settled> {
        reload()
        return settled.mapNotNull { item ->
            pageIds.remove(item.requestId)?.let { pageId ->
                val reply = item.reply
                if (accountRequests.remove(item.requestId) && reply is DappReply.Result) {
                    page.gave(DappPageAccounts.addresses(reply.json))
                }
                Settled(item.requestId, json(pageId, reply))
            }
        }
    }

    private fun reload() {
        val signing = decisions.signing
        cards =
            listOfNotNull(signing) +
            session.pendingApprovals(now()).filter { it.approvalId != signing?.id }.map {
                Card(it.approvalId, it.origin, it.blocked, it.warnings.map(::warningCopy), it.card)
            }
    }

    /** Wallet API error codes and the page's reply shapes. */
    companion object {
        private const val UNKNOWN_ERROR = 163L
        private const val UNKNOWN_ERROR_MESSAGE = "The wallet request failed"
        private const val USER_REFUSED = 113L
        private const val USER_REFUSED_MESSAGE = "The user refused the operation"
        private const val ACCOUNTS_METHOD = "wallet_requestAccounts"

        /**
         * The extension's `SURFACE_COOLDOWN_MS` (`approval-surface.ts`): after the person cancels a
         * site's card, that site's next card-raising request is refused without a card for this
         * long, so a page cannot put a card straight back.
         */
        const val SURFACE_COOLDOWN_MS = 1_000.0

        /** Methods that can raise a card. */
        private val CARD_METHODS =
            setOf(
                "wallet_requestAccounts",
                "mc_requestAccounts",
                "wallet_signTypedData",
                "wallet_switchStarknetChain",
                "wallet_watchAsset",
                "wallet_addInvokeTransaction",
                "mc_strk20Register",
                "wallet_strk20Balances",
                "wallet_strk20InvokeTransaction",
                "wallet_strk20ShadowAccountCommitment",
            )

        /** A site warning in the extension's words (`insight-messages.ts`). */
        fun warningCopy(warning: SiteWarning): String =
            when (warning) {
                SiteWarning.Unparseable -> DappCopy.siteInsightUnparseable
                SiteWarning.Blocklisted -> DappCopy.siteInsightBlocklisted
                SiteWarning.Punycode -> DappCopy.siteInsightPunycode
                is SiteWarning.Lookalike -> DappCopy.siteInsightLookalike.replace("{target}", warning.target)
                is SiteWarning.RiskyTld -> DappCopy.siteInsightRiskyTld.replace("{tld}", warning.tld)
                SiteWarning.ConnectedBefore -> DappCopy.siteInsightConnectedBefore
                SiteWarning.FirstSeen -> DappCopy.siteInsightFirstSeen
                SiteWarning.NewSite -> DappCopy.siteInsightNewSite
            }

        /** The page's `{ id, result | error }`; [id] is a validated UUID and a result the core's JSON. */
        private fun json(
            id: String,
            reply: DappReply,
        ): String =
            when (reply) {
                is DappReply.Result -> """{"id":"$id","result":${reply.json}}"""
                is DappReply.Error -> errorJson(id, reply.code, reply.message, reply.data)
                is DappReply.Pending, is DappReply.Read -> errorJson(id, UNKNOWN_ERROR, UNKNOWN_ERROR_MESSAGE, null)
            }

        private fun errorJson(
            id: String,
            code: Long,
            message: String,
            data: String?,
        ): String {
            val error = JSONObject().put("code", code).put("message", message)
            if (data != null) error.put("data", data)
            return """{"error":$error,"id":"$id"}"""
        }
    }
}

// ponytail: the card's decoded `domain`/`message` rows are not shown; the sheet shows the exact
// document. Rendering them is a sign-sheet redesign, not part of the v0.11.0 bump.

/** A typed-data card's request, or null for a connection. */
private fun signRequest(card: DappCard): DappRequestSink.SignRequest? =
    (card as? DappCard.SignTypedData)?.let {
        DappRequestSink.SignRequest(
            accountId = it.accountId,
            address = it.address,
            summary = it.summary,
            document = indentedJson(it.typedDataJson),
            calls = it.callSummaries,
            risks = it.flags.map { flag -> flag.message },
            poisoned = it.flags.any { flag -> flag.code == RiskFlagCode.ADDRESS_POISONING },
            outsideExecution = it.outsideExecution,
        )
    }

/**
 * [json] re-indented one value per line: it is never parsed, so no number or key order can change
 * between what is shown and what is signed (as iOS `indented`). String contents are copied verbatim;
 * only whitespace outside strings moves.
 */
internal fun indentedJson(json: String): String = JsonIndenter().apply { json.forEach(::take) }.text

/** [indentedJson]'s walk: string text is copied as is; outside it, only structure moves. */
private class JsonIndenter {
    private val out = StringBuilder()
    private var depth = 0
    private var inString = false
    private var escaped = false

    val text: String get() = out.toString()

    fun take(char: Char) = if (inString) inside(char) else outside(char)

    private fun inside(char: Char) {
        out.append(char)
        when {
            escaped -> escaped = false
            char == '\\' -> escaped = true
            char == '"' -> inString = false
        }
    }

    private fun outside(char: Char) {
        when (char) {
            '"' -> {
                inString = true
                out.append(char)
            }

            '{', '[' -> {
                depth += 1
                out.append(char)
                newline()
            }

            '}', ']' -> {
                depth -= 1
                newline()
                out.append(char)
            }

            ',' -> {
                out.append(char)
                newline()
            }

            ':' -> {
                out.append(": ")
            }

            else -> {
                if (!char.isWhitespace()) out.append(char)
            }
        }
    }

    private fun newline() {
        out.append('\n').append("  ".repeat(depth))
    }
}

/**
 * Whether [kind] is a card mobile declines on arrival: a STRK20 card that needs a write [writes]
 * does not offer ([strk20NeedsAbsentWrite]), and a presented multisig's invoke (v0.14.0), refused
 * while still queued because once approved the core holds it in flight and a deny no longer
 * answers the page. Mobile never presents a multisig today (`setSelectedMultisig` is unset).
 */
internal fun isUnshown(
    kind: DappCard,
    writes: () -> PrivacyCapabilities = { PrivacyWrites.capabilities },
): Boolean =
    (isStrk20(kind) && strk20NeedsAbsentWrite(kind, writes())) ||
        (kind is DappCard.Invoke && kind.multisigThreshold != null)
