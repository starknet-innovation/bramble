package org.bramble.wallet.privacy

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyReply
import org.bramble.core.StepReply
import org.bramble.core.Strk20Progress
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofPurpose
import org.bramble.core.Strk20ProofSessionInterface
import org.bramble.core.Strk20ProofStep
import org.bramble.core.privacyDiscoveryUrl
import org.bramble.wallet.send.RpcEndpoint
import java.net.URI

/**
 * Moves one STRK20 proof body within its time in all: (url, body, milliseconds left, reply bound)
 * → (status, reply); throws on a transport failure. A function type, not a `fun interface`: a
 * suspend SAM conversion fails on ART with `AbstractMethodError`.
 */
typealias Strk20Post = suspend (url: String, body: ByteArray, timeoutMs: Int, maxBytes: Int) -> Pair<Int, ByteArray>

/**
 * Relays one core `Strk20ProofSession` (registration or shield) until it hands back its review,
 * twin of the iOS `Strk20ProofDriver`. The core decides every step, URL and body; this host only
 * moves bytes, under the same viewing-key terms as [PrivacyDriver] (docs/privacy.md §1.1): a
 * `Post` body is sent unread and unlogged, never redirected, and zeroed when the exchange ends.
 *
 * Added host guarantees: a `Post` goes only to the bundled privacy gateway (the directory of the
 * network's discovery URL, `generated/privacy.json`), anything else is a transport failure and
 * nothing is sent; a request is abandoned at its step's `deadlineMs` (absolute on [clock], the
 * core's monotonic clock); and every RPC step uses [endpoint], the one node that proved the chain,
 * which the review's send plan then reuses.
 */
class Strk20ProofDriver(
    val endpoint: RpcEndpoint,
    network: NetworkId,
    private val clock: () -> ULong,
    private val privacy: Strk20Post = ::privacyHttpsPost,
    private val gateway: String? = privacyDiscoveryUrl(network)?.let(::strk20Gateway),
) {
    /**
     * Runs [session] to `Review` or `ShieldReview`. Throws the core's refusal; cancellation or
     * any failure cancels the session, which releases its claim. [onProgress] sees each new phase.
     */
    suspend fun prepare(
        session: Strk20ProofSessionInterface,
        onProgress: (Strk20Progress) -> Unit = {},
    ): Strk20ProofStep {
        var reply: PrivacyReply = PrivacyReply.Start(clock())
        var shown: Strk20Progress? = null
        var reviewed = false
        try {
            while (true) {
                kotlin.coroutines.coroutineContext.ensureActive()
                val step = withContext(Dispatchers.Default) { session.advance(reply) }
                session.progress()?.takeIf { it != shown }?.let {
                    shown = it
                    onProgress(it)
                }
                reply =
                    when (step) {
                        is Strk20ProofStep.Post -> {
                            post(step)
                        }

                        is Strk20ProofStep.Rpc -> {
                            rpc(step.id, step.body, step.purpose == Strk20ProofPurpose.CHAIN_ID, step.deadlineMs)
                        }

                        is Strk20ProofStep.Wait -> {
                            delay(step.delayMs.toLong())
                            PrivacyReply.WaitElapsed(clock())
                        }

                        is Strk20ProofStep.Review, is Strk20ProofStep.ShieldReview -> {
                            reviewed = true
                            return step
                        }

                        // Multisig and sponsored outcomes have no screen here: fail closed.
                        is Strk20ProofStep.Held, is Strk20ProofStep.CallSetProved,
                        is Strk20ProofStep.SponsoredShieldReview,
                        -> {
                            throw Strk20ProofException.Refused()
                        }
                    }
            }
        } finally {
            if (!reviewed) session.cancel()
        }
    }

    /** One shield-plan check read, on the flow's endpoint. */
    suspend fun check(
        id: ULong,
        body: String,
        deadline: ULong,
    ): StepReply =
        if (remaining(deadline) == 0uL) {
            StepReply.TransportFailure(id, clock())
        } else {
            endpoint.exchange(id, body, bindsChain = false, write = false)
        }

    private suspend fun post(step: Strk20ProofStep.Post): PrivacyReply =
        try {
            val left = remaining(step.deadlineMs)
            // Sponsored shield has no review yet: never ask the sponsor. A transport failure
            // keeps the core on the self-paid route.
            if (left == 0uL || step.purpose == Strk20ProofPurpose.SPONSOR_QUOTE || !strk20Allowed(step.url, gateway)) {
                PrivacyReply.TransportFailure(step.id, clock())
            } else {
                val timeout = left.coerceAtMost(Int.MAX_VALUE.toULong()).toInt()
                runCatching {
                    val (status, body) = privacy(step.url, step.body, timeout, step.maxResponseBytes.toInt())
                    PrivacyReply.Http(step.id, status.toUShort(), body, clock()) as PrivacyReply
                }.onFailure { if (it is CancellationException) throw it }
                    .getOrElse { PrivacyReply.TransportFailure(step.id, clock()) }
            }
        } finally {
            step.body.fill(0)
        }

    // ponytail: an RPC read is not cut off at its deadline, only judged late; the core refuses
    // any answer after it. Race the transport if a hung node ever matters.
    private suspend fun rpc(
        id: ULong,
        body: String,
        bindsChain: Boolean,
        deadline: ULong,
    ): PrivacyReply {
        val reply = if (remaining(deadline) == 0uL) null else endpoint.exchange(id, body, bindsChain, write = false)
        return if (reply is StepReply.Rpc) {
            PrivacyReply.Rpc(
                id,
                reply.body,
                clock(),
            )
        } else {
            PrivacyReply.TransportFailure(id, clock())
        }
    }

    private fun remaining(deadline: ULong): ULong {
        val now = clock()
        return if (deadline > now) deadline - now else 0uL
    }
}

/** The gateway a discovery URL lives in: everything up to and including its last `/`. */
fun strk20Gateway(discovery: String): String? {
    val uri = runCatching { URI(discovery) }.getOrNull()
    return discovery.substring(0, discovery.lastIndexOf('/') + 1).takeIf { uri?.scheme == "https" && uri.host != null }
}

/** Whether a proof step may post to [url]: HTTPS, inside [gateway], no credentials, query or `..`. */
fun strk20Allowed(
    url: String,
    gateway: String?,
): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    return gateway != null &&
        uri.scheme == "https" &&
        uri.rawUserInfo == null &&
        uri.rawQuery == null &&
        uri.rawFragment == null &&
        uri.path.split('/').none { it == ".." } &&
        url.startsWith(gateway)
}
