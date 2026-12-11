package org.bramble.wallet.portfolio

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.bramble.core.ActivityBook
import org.bramble.core.ActivityEntry
import org.bramble.core.ActivityMerge
import org.bramble.core.ActivityView
import org.bramble.core.BalanceOutcome
import org.bramble.core.HistoryScan
import org.bramble.core.HttpHeader
import org.bramble.core.HttpMethod
import org.bramble.core.HttpRequest
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.RelayRefreshStep
import org.bramble.core.RelaySignatureRefreshInterface
import org.bramble.core.RelaySignatureRow
import org.bramble.core.RpcLimits
import org.bramble.core.RpcReply
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.bramble.core.ScanStep
import org.bramble.core.TokenConfig
import org.bramble.core.balanceJudge
import org.bramble.core.balanceRequests
import org.bramble.core.rpcChainIdRequest
import org.bramble.core.rpcVerifyChainId
import org.bramble.wallet.ReliabilityDiagnostics
import java.net.URL

/** JSON-RPC calls sent at once to one endpoint; the rest wait for the batch before them. */
private const val RPC_BATCH = 4

private const val NANOS_PER_MS = 1_000_000L

/**
 * One activity read for [PortfolioStore.refreshActivity].
 *
 * @property accountId The account record id.
 * @property network The network, with the RPC endpoints the scan fails over across.
 * @property tokens The tracked tokens whose transfers count as activity.
 * @property now The read's timestamp in milliseconds.
 */
internal data class ActivityTarget(
    val accountId: String,
    val network: NetworkInfo,
    val tokens: List<TokenConfig>,
    val now: Double,
)

/**
 * The byte-moving half of [PortfolioStore]: posts the core's JSON-RPC calls through [transport]
 * under the core's [limits], and fails over across endpoints that first prove their chain id. The
 * core builds every request and judges every reply; a transport failure is an answer to judge,
 * never an exception here.
 */
internal class PortfolioReads(
    val transport: PortfolioTransport,
    private val limits: RpcLimits,
) {
    /** One balance read at [url]; null when the endpoint failed in transport, so the next is tried. */
    suspend fun balancesAt(
        address: String,
        tokens: List<TokenConfig>,
        url: String,
    ): BalanceOutcome? {
        // A refused address is a failed read, as iOS's `try?` makes it; never a crash.
        val calls =
            runCatching { balanceRequests(1u, address, tokens) }.getOrNull()
                ?: return BalanceOutcome.Failed
        val judged = balanceJudge(1u, tokens, sendAll(calls, url))
        return if (judged is BalanceOutcome.Transport) null else judged
    }

    /**
     * The scope's activity: Starkscan when the core permits and it answers, else the RPC scan with
     * failover. Null when [current] reports a lock overtook a read; nothing is
     * applied to [book] then.
     */
    suspend fun activityView(
        book: ActivityBook,
        explorerAllowed: Boolean,
        target: ActivityTarget,
        current: () -> Boolean,
    ): ActivityView? {
        val net = target.network.network
        val request =
            book.starkscanRequest(
                target.accountId,
                net,
                target.tokens,
                explorerAllowed,
                target.now,
            )
        val lane =
            request?.let {
                val started = System.nanoTime()
                val outcome = transport.perform(it)
                val elapsedMs = (System.nanoTime() - started) / NANOS_PER_MS
                if (!current()) return null
                book.starkscanApply(target.accountId, net, target.tokens, outcome, target.now).also { merge ->
                    ReliabilityDiagnostics.recordExplorer(outcome, applied = merge != null, elapsedMs = elapsedMs)
                }
            }
        return if (lane != null) finish(lane, target.network, current) else scanHistory(book, target, current)
    }

    /**
     * A merge's status reads for new outgoing legs ([ActivityMerge.requests]), on the first verified
     * endpoint; a failed POST is left out, and with no endpoint the rows merge without them. Null,
     * with nothing written, when [current] reports a lock overtook the reads.
     */
    private suspend fun finish(
        merge: ActivityMerge,
        network: NetworkInfo,
        current: () -> Boolean,
    ): ActivityView? {
        val requests = merge.requests()
        val responses =
            if (requests.isEmpty()) {
                emptyList()
            } else {
                firstAnswer(network) { url ->
                    sendAll(requests, url).mapNotNull { reply ->
                        reply.body?.takeIf { reply.status == 200.toUShort() }?.let { RpcResponse(reply.id, it) }
                    }
                }.orEmpty()
            }
        return if (current()) merge.finish(responses) else null
    }

    /** The RPC history scan; an unavailable scan or no answering endpoint marks history unavailable. */
    private suspend fun scanHistory(
        book: ActivityBook,
        target: ActivityTarget,
        current: () -> Boolean,
    ): ActivityView? {
        val net = target.network.network
        // CoreException from the constructor or `finish()` marks history unavailable (iOS `try?`).
        val scan = runCatching { HistoryScan(target.accountId, net, target.tokens) }.getOrNull()
        val rows = scan?.let { firstAnswer(target.network) { url -> scanAt(it, url) } }
        return if (rows != null) {
            finish(book.scanApply(target.accountId, net, rows, target.now), target.network, current)
        } else {
            book.markUnavailable(target.accountId, net, target.now)
        }
    }

    /** Runs [scan] from the start against [url]; null when the endpoint failed in transport. */
    private suspend fun scanAt(
        scan: HistoryScan,
        url: String,
    ): List<ActivityEntry>? {
        scan.restart()
        var calls = scan.nextCalls()
        while (calls.isNotEmpty()) {
            if (sendAll(calls, url).any { scan.accept(it) == ScanStep.TRANSPORT }) return null
            calls = scan.nextCalls()
        }
        return runCatching { scan.finish() }.getOrNull()
    }

    /**
     * Runs the core's relay reads ([refresh]) on the first verified endpoint ([relayRefreshLoop]).
     * Null, with the reads left unanswered, when [current] reports a lock overtook them.
     */
    suspend fun relayRows(
        refresh: RelaySignatureRefreshInterface,
        network: NetworkInfo,
        current: () -> Boolean,
    ): List<RelaySignatureRow>? =
        relayRefreshLoop(refresh, { batch -> firstAnswer(network) { url -> sendAll(batch, url) } }, current)

    /** `withRpcFallback`: each endpoint proves its chain id first; `null` from `attempt` = next. */
    suspend fun <T> firstAnswer(
        network: NetworkInfo,
        attempt: suspend (String) -> T?,
    ): T? {
        for (url in network.rpcUrls) {
            if (!verify(url, network.network)) continue
            attempt(url)?.let { return it }
        }
        return null
    }

    suspend fun verify(
        url: String,
        network: NetworkId,
    ): Boolean {
        val reply = send(RpcRequest(0u, rpcChainIdRequest(0u), limits.maxBodyBytes), url)
        return reply.status == 200.toUShort() &&
            reply.body?.let { runCatching { rpcVerifyChainId(it, 0u, network) }.getOrDefault(false) } == true
    }

    suspend fun send(
        call: RpcRequest,
        url: String,
    ): RpcReply {
        val started = System.nanoTime()
        val outcome =
            transport.perform(
                HttpRequest(
                    HttpMethod.POST,
                    url,
                    listOf(HttpHeader("Content-Type", "application/json")),
                    call.body,
                    call.maxResponseBytes,
                    limits.deadlineMs,
                ),
            )
        runCatching { URL(url) }.getOrNull()?.let {
            ReliabilityDiagnostics.recordRpc(it, outcome, (System.nanoTime() - started) / NANOS_PER_MS)
        }
        return RpcReply(call.id, outcome.status, outcome.body?.decodeToString())
    }

    /** Posts [calls] to [url] in batches; each reply carries its request id, unanswered on failure. */
    suspend fun sendAll(
        calls: List<RpcRequest>,
        url: String,
    ): List<RpcReply> =
        coroutineScope {
            calls.chunked(RPC_BATCH).flatMap { batch -> batch.map { async { send(it, url) } }.awaitAll() }
        }
}

/**
 * The core's relay read loop: posts each batch through [post] (null: no endpoint answered) and
 * answers every request, a failed or missing reply with an empty body, until the core is done.
 * Null, with the batch left unanswered, when [current] reports a lock overtook it.
 */
internal suspend fun relayRefreshLoop(
    refresh: RelaySignatureRefreshInterface,
    post: suspend (List<RpcRequest>) -> List<RpcReply>?,
    current: () -> Boolean,
): List<RelaySignatureRow>? {
    var requests = refresh.requests()
    while (true) {
        val replies = post(requests).orEmpty()
        val responses =
            requests.map { call ->
                val reply = replies.firstOrNull { it.id == call.id }
                RpcResponse(call.id, reply?.body?.takeIf { reply.status == 200.toUShort() }.orEmpty())
            }
        if (!current()) return null
        when (val step = refresh.answer(responses)) {
            is RelayRefreshStep.Read -> requests = step.requests
            is RelayRefreshStep.Done -> return step.rows
        }
    }
}
