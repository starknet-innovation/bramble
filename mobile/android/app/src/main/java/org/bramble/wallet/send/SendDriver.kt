package org.bramble.wallet.send

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.bramble.core.AccountRecord
import org.bramble.core.NetworkInfo
import org.bramble.core.RpcPurpose
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.TransferPlan
import org.bramble.core.rpcChainIdRequest
import org.bramble.core.rpcVerifyChainId
import org.bramble.wallet.RefusedWriteException
import org.bramble.wallet.RpcClient
import org.bramble.wallet.RpcPost
import org.bramble.wallet.ledger.DeviceSigning
import org.bramble.wallet.ledger.LedgerSigner
import java.net.URL

/**
 * Relays one core `TransferPlan` over HTTPS, mirroring the iOS `SendDriver`. The plan decides
 * every step; this only picks the endpoint, sleeps for `Wait`, and hands replies back.
 *
 * Host guarantees (mobile/docs/transactions.md §3, "Endpoint binding"): the first endpoint that
 * proves the chain serves every later step of the plan, with no failover; a write is posted
 * exactly once, never retried, and never follows a redirect. The reads the plan offers ahead
 * (`readAhead`) are posted beside its step, to that endpoint only.
 * HTTP goes through [RpcClient.post], the app's one bounded, redirect-refusing-for-writes path.
 *
 * A Ledger account's plan asks for its device (`Device`, `DeviceRetry`): each APDU goes through
 * the signer and, after a refusal, the person tries again or cancels; a cancel closes the plan.
 * The device link closes whenever [run] returns.
 */
class SendDriver(
    /** The core plan this relays; closed by the owner (`SendFlowModel`), never here. */
    val plan: TransferPlan,
    /**
     * The plan's endpoint binding: a new one per plan, or one an earlier plan of the same flow
     * bound (a STRK20 proof, then its send), so the whole flow stays on one node.
     */
    private val bound: RpcEndpoint,
    /**
     * The record the caller built [plan] for, shown on the Ledger sheet as the signer; null shows
     * none. Never pass any other record.
     */
    private val account: AccountRecord? = null,
    /** The Ledger a device step goes to; null is the app's ([LedgerSigner.shared]). */
    private val signer: DeviceSigning? = null,
) {
    constructor(
        plan: TransferPlan,
        network: NetworkInfo,
        /** How each step's bytes move: [RpcClient.https] unless a test passes a fixture node. */
        transport: RpcPost = RpcClient.https,
        account: AccountRecord? = null,
        signer: DeviceSigning? = null,
    ) : this(plan, RpcEndpoint(network, transport), account, signer)

    /**
     * Advances from [reply] until the plan needs the user: Review, Broadcast, Finished, Failed.
     * Device steps are answered on the Ledger; a cancel there is Failed as `SIGNING_FAILED`, the
     * plan closed.
     */
    suspend fun run(
        reply: StepReply,
        onStep: (SendStep) -> Unit = {},
    ): SendStep {
        var used: DeviceSigning? = null
        try {
            return relay(reply, onStep) { used = it }
        } finally {
            used?.finish()
        }
    }

    private suspend fun relay(
        reply: StepReply,
        onStep: (SendStep) -> Unit,
        using: (DeviceSigning) -> Unit,
    ): SendStep {
        var next = reply
        var reads = emptyList<RpcResponse>()
        while (true) {
            val step = withContext(Dispatchers.Default) { plan.advanceWith(next, reads) }
            reads = emptyList()
            next =
                when (step) {
                    is SendStep.Rpc -> {
                        onStep(step)
                        if (step.isWrite) {
                            bound.exchange(step.id, step.body, step.purpose, true)
                        } else {
                            val ahead = withContext(Dispatchers.Default) { plan.readAhead() }
                            bound.read(step.id, step.body, step.purpose, ahead).also { reads = it.ahead }.reply
                        }
                    }

                    is SendStep.Wait -> {
                        delay(step.delayMs.toLong())
                        StepReply.WaitElapsed
                    }

                    is SendStep.Device, is SendStep.DeviceRetry -> {
                        device(step, using) ?: return cancelled()
                    }

                    else -> {
                        return step
                    }
                }
        }
    }

    /** The Ledger's answer to a device step; null when the person cancelled. */
    private suspend fun device(
        step: SendStep,
        using: (DeviceSigning) -> Unit,
    ): StepReply? {
        val ledger = (signer ?: LedgerSigner.shared)?.also(using)
        return when (step) {
            is SendStep.Device -> ledger?.exchange(step.apdu, account)
            is SendStep.DeviceRetry -> StepReply.RetryDevice.takeIf { ledger?.refused(step.reason, account) == true }
            else -> null
        }
    }

    /** The person cancelled on the device sheet: the plan closes with nothing signed. */
    private fun cancelled(): SendStep {
        plan.cancel()
        return SendStep.Failed(SendFailure(SendFailureCode.SIGNING_FAILED, null, null))
    }

    /** Lets a review retry probe the endpoints again; refused once a write has been sent. */
    fun releaseEndpoint() = bound.release()

    /**
     * One read for a flow riding this plan's bound endpoint (the sponsored deploy's class reads):
     * the reply body, or "" when the endpoint did not answer, so the caller's core decides.
     */
    suspend fun read(
        id: ULong,
        body: String,
    ): String = (bound.exchange(id, body, bindsChain = false, write = false) as? StepReply.Rpc)?.body ?: ""
}

/**
 * One plan's endpoint binding, shared by every sans-IO plan the core hands out ([SendDriver],
 * the multisig plans): the first `ChainId` step binds the first endpoint that proves the chain,
 * every later step goes to that endpoint with no failover, and a write is posted exactly once,
 * never retried, never redirected.
 */
class RpcEndpoint(
    network: NetworkInfo,
    private val transport: RpcPost,
) {
    private val urls = network.rpcUrls.map(::URL)
    private val networkId = network.network

    /** The endpoint bound for the rest of the plan once it proved the chain, or null before. */
    var endpoint: URL? = null
        private set

    /** How many signed writes were posted; once non-zero the endpoint is never released. */
    var writesSent = 0
        private set

    /** Lets a retry probe the endpoints again; refused once a write has been sent. */
    fun release() {
        if (writesSent == 0) endpoint = null
    }

    private fun now(): ULong = System.currentTimeMillis().toULong()

    /**
     * Sends one step and returns the reply the plan reads. A write's non-200 HTTP reply goes back as
     * `Rpc` with its status and URL, so the core can tell a gateway refusal or a 429 (nothing sent)
     * from a lost reply; every other failure is a `TransportFailure`.
     */
    suspend fun exchange(
        id: ULong,
        body: String,
        purpose: RpcPurpose,
        write: Boolean,
    ): StepReply = exchange(id, body, purpose == RpcPurpose.CHAIN_ID, write)

    /**
     * [exchange] for a plan with its own purpose vocabulary (a STRK20 proof or shield plan):
     * [bindsChain] marks its chain-id step.
     */
    suspend fun exchange(
        id: ULong,
        body: String,
        bindsChain: Boolean,
        write: Boolean,
    ): StepReply =
        withContext(Dispatchers.IO) {
            if (endpoint == null && bindsChain && !write) {
                bind(id, body, emptyList()).reply
            } else {
                if (endpoint == null && !write) probe()
                endpoint?.let { url -> relay(url, id, body, write) } ?: StepReply.TransportFailure(id, now())
            }
        }

    /** What [read] got back. */
    data class Reads(
        /** The step's own reply. */
        val reply: StepReply,
        /** The replies to the reads posted beside it, those that arrived in full. */
        val ahead: List<RpcResponse>,
    )

    /**
     * [exchange] for a read, posting the plan's [ahead] reads beside it to the same endpoint. One
     * that failed is left out, so the plan asks for it again. While no endpoint has proved the
     * chain they go beside each candidate's chain read, and only the proven one's are used.
     */
    suspend fun read(
        id: ULong,
        body: String,
        purpose: RpcPurpose,
        ahead: List<RpcRequest>,
    ): Reads =
        withContext(Dispatchers.IO) {
            val url = endpoint
            when {
                url != null -> {
                    val answers = answers(ahead, url)
                    Reads(exchange(id, body, purpose, false), answers.awaitAll().filterNotNull())
                }

                purpose == RpcPurpose.CHAIN_ID -> {
                    bind(id, body, ahead)
                }

                else -> {
                    Reads(exchange(id, body, purpose, false), emptyList())
                }
            }
        }

    /** Posts [requests] to [url] at the same time; one that fails answers null. */
    private fun CoroutineScope.answers(
        requests: List<RpcRequest>,
        url: URL,
    ): List<Deferred<RpcResponse?>> =
        requests.map { request ->
            async {
                runCatching { transport.post(url, request.body, false) }
                    .map { RpcResponse(request.id, it) }
                    .getOrNull()
            }
        }

    /** Posts one step to the bound [url]; a [write] is counted before it is posted, and posted once. */
    private fun relay(
        url: URL,
        id: ULong,
        body: String,
        write: Boolean,
    ): StepReply {
        if (write) writesSent += 1
        return runCatching { transport.post(url, body, write) }
            .map { StepReply.Rpc(id, it, now()) as StepReply }
            .getOrElse { failure ->
                if (write && failure is RefusedWriteException) {
                    StepReply.Rpc(id, failure.body, now(), failure.status.toUShort(), url.toString())
                } else {
                    StepReply.TransportFailure(id, now())
                }
            }
    }

    private fun probe() {
        endpoint =
            urls.firstOrNull { url ->
                runCatching {
                    rpcVerifyChainId(
                        transport.post(url, rpcChainIdRequest(0u), false),
                        0u,
                        networkId,
                    )
                }.getOrDefault(false)
            }
    }

    private suspend fun bind(
        id: ULong,
        body: String,
        ahead: List<RpcRequest>,
    ): Reads {
        var mismatch: String? = null
        for (url in urls) {
            val (text, answers) =
                coroutineScope {
                    val answers = answers(ahead, url)
                    runCatching { transport.post(url, body, false) }.getOrNull() to answers.awaitAll().filterNotNull()
                }
            if (text == null) continue
            if (runCatching { rpcVerifyChainId(text, id, networkId) }.getOrDefault(false)) {
                endpoint = url
                return Reads(StepReply.Rpc(id, text, now()), answers)
            }
            if (mismatch == null) mismatch = text
        }
        val reply = mismatch?.let { StepReply.Rpc(id, it, now()) } ?: StepReply.TransportFailure(id, now())
        return Reads(reply, emptyList())
    }
}
