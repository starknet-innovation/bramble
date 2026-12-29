package org.bramble.wallet.privacy

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.bramble.core.HttpMethod
import org.bramble.core.HttpRequest
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyPurpose
import org.bramble.core.PrivacyReply
import org.bramble.core.PrivacyStep
import org.bramble.core.StepReply
import org.bramble.core.Strk20CallSetPreparationInterface
import org.bramble.core.Strk20Progress
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofPurpose
import org.bramble.core.Strk20ProofRefreshInterface
import org.bramble.core.Strk20ProofSessionInterface
import org.bramble.core.Strk20ProofStep
import org.bramble.core.Strk20RelaySubmissionInterface
import org.bramble.core.Strk20SpendSessionInterface
import org.bramble.core.Strk20SpendStep
import org.bramble.core.maxPrivacyResponseBytes
import org.bramble.core.privacyDiscoveryUrl
import org.bramble.wallet.portfolio.BoundedHttp
import org.bramble.wallet.portfolio.PortfolioTransport
import org.bramble.wallet.send.RpcEndpoint
import java.net.URI

/**
 * Moves one STRK20 proof body within its time in all: (url, body, milliseconds left, reply bound)
 * → (status, reply); throws on a transport failure. A function type, not a `fun interface`: a
 * suspend SAM conversion fails on ART with `AbstractMethodError`.
 */
typealias Strk20Post = suspend (url: String, body: ByteArray, timeoutMs: Int, maxBytes: Int) -> Pair<Int, ByteArray>

/**
 * Relays one core `Strk20ProofSession` (registration or shield) until it hands back its review, or
 * a `Strk20SpendSession` (private send, unshield) through its review and relay ([spend]), twin of
 * the iOS `Strk20ProofDriver`. The core decides every step, URL and body; this host only
 * moves bytes, under the same viewing-key terms as [PrivacyDriver] (docs/privacy.md §1.1): a
 * `Post` body is sent unread and unlogged, never redirected, and zeroed when the exchange ends.
 *
 * Added host guarantees: a `Post` goes only to the bundled privacy gateway (the directory of the
 * network's discovery URL, `generated/privacy.json`), or, for the sponsor's quote and execute, to
 * the sponsor route on the gateway's host; anything else is a transport failure and nothing is sent; a request is
 * abandoned at its step's `deadlineMs` (absolute on [clock], the core's monotonic clock); and every
 * RPC step uses [endpoint], the one node that proved the chain, which the review's send plan then
 * reuses. A confirmed sponsored shield is relayed by [sponsored].
 */
class Strk20ProofDriver(
    val endpoint: RpcEndpoint,
    network: NetworkId,
    /** The core's monotonic clock this driver judges deadlines on. */
    internal val clock: () -> ULong,
    private val privacy: Strk20Post = ::privacyHttpsPost,
    private val gateway: String? = privacyDiscoveryUrl(network)?.let(::strk20Gateway),
    private val http: PortfolioTransport = BoundedHttp,
    /** Wall-clock Unix ms, only for the sponsor quote's validity window. */
    private val unixMs: () -> ULong = { System.currentTimeMillis().toULong() },
) {
    /**
     * Runs [session] to `Review`, `ShieldReview` or `SponsoredShieldReview`. Throws the core's refusal; cancellation or
     * any failure cancels the session, which releases its claim. [onProgress] sees each new phase.
     */
    suspend fun prepare(
        session: Strk20ProofSessionInterface,
        onProgress: (Strk20Progress) -> Unit = {},
    ): Strk20ProofStep {
        var reply: PrivacyReply = PrivacyReply.Start(clock())
        var shown: Strk20Progress? = null
        var reviewed = false
        var quoted = false
        try {
            while (true) {
                kotlin.coroutines.coroutineContext.ensureActive()
                val answered = reply
                val step =
                    withContext(Dispatchers.Default) {
                        if (quoted) session.answerSponsorQuote(answered, unixMs()) else session.advance(answered)
                    }
                session.progress()?.takeIf { it != shown }?.let {
                    shown = it
                    onProgress(it)
                }
                reply = answer(step) ?: run {
                    reviewed = true
                    return step
                }
                quoted = step is Strk20ProofStep.Post && step.purpose == Strk20ProofPurpose.SPONSOR_QUOTE
            }
        } finally {
            if (!reviewed) session.cancel()
        }
    }

    /**
     * Relays a private send or unshield ([Strk20SpendSessionInterface]) from [first] until it
     * needs the person (`Review`) or ends (`Submitted`, `OutcomeUnknown`). Relay bodies go only
     * inside the gateway, like a proof body, and are zeroed; `RelayExecute` is posted once, never
     * retried, and under `NonCancellable`, so its reply always goes back to the core, which settles
     * it (the caller keeps this run alive past the screen, [Strk20Spend.submit]). Any throw cancels
     * the session; if that abandons a dispatched write, the result is `OutcomeUnknown`.
     */
    suspend fun spend(
        session: Strk20SpendSessionInterface,
        first: Strk20SpendStep,
    ): Strk20SpendStep = relay(first, session::advance) { session.cancel() }

    /**
     * The relay loop from [first]. On a throw, [abandoned] is told whether the write was posted and
     * answers whether that leaves its outcome unknown.
     */
    internal suspend fun relay(
        first: Strk20SpendStep,
        advance: (PrivacyReply) -> Strk20SpendStep,
        abandoned: (posted: Boolean) -> Boolean,
    ): Strk20SpendStep {
        var step = first
        var posted = false
        // The loop only leaves by returning a terminal step or by a throw, caught here.
        val failure =
            runCatching {
                while (true) {
                    val reply =
                        when (val current = step) {
                            is Strk20SpendStep.Review, is Strk20SpendStep.Submitted, Strk20SpendStep.OutcomeUnknown -> {
                                return current
                            }

                            is Strk20SpendStep.Proof -> {
                                kotlin.coroutines.coroutineContext.ensureActive()
                                answer(current.step) ?: throw Strk20ProofException.Refused()
                            }

                            is Strk20SpendStep.BalanceRead -> {
                                kotlin.coroutines.coroutineContext.ensureActive()
                                answer(current.step, current.deadlineMs)
                            }

                            is Strk20SpendStep.Price -> {
                                kotlin.coroutines.coroutineContext.ensureActive()
                                get(current.id, current.url, current.deadlineMs, current.maxResponseBytes)
                            }

                            is Strk20SpendStep.RelayQuote -> {
                                kotlin.coroutines.coroutineContext.ensureActive()
                                post(
                                    current.id,
                                    current.url,
                                    current.body,
                                    current.deadlineMs,
                                    current.maxResponseBytes,
                                )
                            }

                            is Strk20SpendStep.RelayExecute -> {
                                // Handed off: never abandoned on cancel, so the core gets its reply.
                                posted = true
                                withContext(NonCancellable) {
                                    post(
                                        current.id,
                                        current.url,
                                        current.body,
                                        current.deadlineMs,
                                        current.maxResponseBytes,
                                    )
                                }
                            }
                        }
                    step = withContext(Dispatchers.Default + NonCancellable) { advance(reply) }
                }
            }.exceptionOrNull()
        // A cancel that abandons a dispatched relay write is an unknown outcome, never a refusal.
        if (abandoned(posted) && failure !is CancellationException) return Strk20SpendStep.OutcomeUnknown
        throw checkNotNull(failure)
    }

    /** The reply to one proof step; null for a review, which is the caller's. */
    internal suspend fun answer(step: Strk20ProofStep): PrivacyReply? =
        when (step) {
            is Strk20ProofStep.Post -> {
                // A failed sponsor quote is the core's self-paid route, decided before review.
                val sponsor = step.purpose == Strk20ProofPurpose.SPONSOR_QUOTE
                post(step.id, step.url, step.body, step.deadlineMs, step.maxResponseBytes, sponsor)
            }

            is Strk20ProofStep.Rpc -> {
                rpc(
                    step.id,
                    step.body,
                    step.purpose == Strk20ProofPurpose.CHAIN_ID,
                    step.deadlineMs,
                )
            }

            is Strk20ProofStep.Wait -> {
                wait(step.delayMs.toLong())
            }

            is Strk20ProofStep.Review, is Strk20ProofStep.ShieldReview, is Strk20ProofStep.SponsoredShieldReview -> {
                null
            }

            // A multisig outcome ends only [callSet]; anywhere else, fail closed.
            is Strk20ProofStep.Held, is Strk20ProofStep.CallSetProved -> {
                throw Strk20ProofException.Refused()
            }
        }

    /** The reply to one step of a private-balance read (a spend's, a site's disclosure), under [deadline]. */
    internal suspend fun answer(
        step: PrivacyStep,
        deadline: ULong,
    ): PrivacyReply =
        when (step) {
            is PrivacyStep.Post -> post(step.id, step.url, step.body, deadline, maxPrivacyResponseBytes())

            is PrivacyStep.Rpc -> rpc(step.id, step.body, step.purpose == PrivacyPurpose.CHAIN_ID, deadline)

            is PrivacyStep.Wait -> wait(step.delayMs.toLong())

            // The session never hands a finished read to the host.
            is PrivacyStep.Finished, is PrivacyStep.Failed -> throw Strk20ProofException.Refused()
        }

    private suspend fun wait(delayMs: Long): PrivacyReply {
        delay(delayMs)
        return PrivacyReply.WaitElapsed(clock())
    }

    /** The independent price GET the core asked for (no secret in it), bounded like a portfolio read. */
    private suspend fun get(
        id: ULong,
        url: String,
        deadline: ULong,
        maxBytes: ULong,
    ): PrivacyReply {
        val left = remaining(deadline)
        if (left == 0uL) return PrivacyReply.TransportFailure(id, clock())
        val outcome = http.perform(HttpRequest(HttpMethod.GET, url, emptyList(), null, maxBytes, left))
        val body = outcome.body
        return if (outcome.status == 0.toUShort() || body == null) {
            PrivacyReply.TransportFailure(id, clock())
        } else {
            PrivacyReply.Http(id, outcome.status, body, clock())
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

    /** One `Post` within the gateway (or, with [sponsor], on its host), zeroing [body] afterwards. */
    internal suspend fun post(
        id: ULong,
        url: String,
        body: ByteArray,
        deadline: ULong,
        maxBytes: ULong,
        sponsor: Boolean = false,
    ): PrivacyReply =
        try {
            val left = remaining(deadline)
            val allowed = if (sponsor) strk20SponsorAllowed(url, gateway) else strk20Allowed(url, gateway)
            if (left == 0uL || !allowed) {
                PrivacyReply.TransportFailure(id, clock())
            } else {
                val timeout = left.coerceAtMost(Int.MAX_VALUE.toULong()).toInt()
                val bound = maxBytes.coerceAtMost(Int.MAX_VALUE.toULong()).toInt()
                runCatching {
                    val (status, reply) = privacy(url, body, timeout, bound)
                    PrivacyReply.Http(id, status.toUShort(), reply, clock()) as PrivacyReply
                }.onFailure { if (it is CancellationException) throw it }
                    .getOrElse { PrivacyReply.TransportFailure(id, clock()) }
            }
        } finally {
            body.fill(0)
        }

    // ponytail: an RPC read is not cut off at its deadline, only judged late; the core refuses
    // any answer after it. Race the transport if a hung node ever matters.
    internal suspend fun rpc(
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
}

/** Milliseconds left until [deadline] on the driver's monotonic clock, zero once passed. */
private fun Strk20ProofDriver.remaining(deadline: ULong): ULong {
    val now = clock()
    return if (deadline > now) deadline - now else 0uL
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

/**
 * Runs a multisig registration or shield ([Strk20CallSetPreparationInterface]) to `Held` (the
 * CallSet the co-owners sign first) or, once resumed with their signatures, `CallSetProved` (the
 * proof, kept by the core on this device). Any other terminal step is refused. Throws the core's
 * refusal; cancellation or any failure cancels the preparation.
 */
suspend fun Strk20ProofDriver.callSet(session: Strk20CallSetPreparationInterface): Strk20ProofStep {
    var reply: PrivacyReply = PrivacyReply.Start(clock())
    var ended = false
    try {
        while (true) {
            kotlin.coroutines.coroutineContext.ensureActive()
            val answered = reply
            val step = withContext(Dispatchers.Default) { session.advance(answered) }
            if (step is Strk20ProofStep.Held || step is Strk20ProofStep.CallSetProved) {
                ended = true
                return step
            }
            reply = answer(step) ?: throw Strk20ProofException.Refused()
        }
    } finally {
        if (!ended) session.cancel()
    }
}

/**
 * A multisig's proved send or unshield ([Strk20RelaySubmissionInterface]), relayed as [spend]
 * relays its last leg: the window reads on [endpoint], then `RelayExecute` once. The submission
 * has no cancel; a throw after its write was handed off is `OutcomeUnknown`.
 */
suspend fun Strk20ProofDriver.submit(submission: Strk20RelaySubmissionInterface): Strk20SpendStep {
    val start: PrivacyReply = PrivacyReply.Start(clock())
    val first = withContext(Dispatchers.Default) { submission.advance(start) }
    return relay(first, submission::advance) { posted -> posted }
}

/**
 * Checks a held relay proof's window ([Strk20ProofRefreshInterface]): true while it can still be
 * sent. Throws the core's `HeldProofExpired` once it was forgotten.
 */
suspend fun Strk20ProofDriver.refresh(check: Strk20ProofRefreshInterface): Boolean {
    val start: PrivacyReply = PrivacyReply.Start(clock())
    var step = withContext(Dispatchers.Default) { check.advance(start) }
    while (step != null) {
        kotlin.coroutines.coroutineContext.ensureActive()
        val reply = answer(step) ?: throw Strk20ProofException.Refused()
        step = withContext(Dispatchers.Default) { check.advance(reply) }
    }
    return true
}
