package org.bramble.wallet.privacy

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.bramble.core.PrivacyReply
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofStep
import org.bramble.core.Strk20SponsoredShieldPlanInterface
import org.bramble.core.Strk20SponsoredShieldReply
import org.bramble.core.Strk20SponsoredShieldStep
import java.net.URI

/** The sponsored-shield route on the gateway host (wallet-core `SPONSOR_URL`'s directory). */
private const val SPONSOR_ROUTE = "/api/sponsored-shield/"

/**
 * Relays a confirmed sponsored shield from [first] (`plan.advance(Confirm)`) until it ends
 * (`Submitted`, `OutcomeUnknown`), twin of the iOS `Strk20ProofDriver.sponsored`. Checks run on the
 * driver's endpoint; `Execute` is posted once to the sponsor under `NonCancellable`, never retried,
 * and its reply always goes back to the core. Callers run it `NonCancellable` from Confirm on
 * ([Strk20Shield]), since a cancel after the core journals the write would orphan it. A throw
 * cancels the plan; the core keeps a handed-off write in its maturity journal.
 */
suspend fun Strk20ProofDriver.sponsored(
    plan: Strk20SponsoredShieldPlanInterface,
    first: Strk20SponsoredShieldStep,
): Strk20SponsoredShieldStep {
    var step = first
    var ended = false
    try {
        while (step !is Strk20SponsoredShieldStep.Submitted && step != Strk20SponsoredShieldStep.OutcomeUnknown) {
            val reply = sponsoredReply(step)
            step = withContext(Dispatchers.Default + NonCancellable) { plan.advance(reply) }
        }
        ended = true
        return step
    } finally {
        if (!ended) plan.cancel()
    }
}

/** The reply to one sponsored step: a check read on the endpoint, or the one execute post. */
private suspend fun Strk20ProofDriver.sponsoredReply(step: Strk20SponsoredShieldStep): Strk20SponsoredShieldReply =
    when (step) {
        is Strk20SponsoredShieldStep.Check -> {
            val read = step.step as? Strk20ProofStep.Rpc ?: throw Strk20ProofException.Refused()
            val answer = rpc(read.id, read.body, bindsChain = false, deadline = read.deadlineMs)
            if (answer is PrivacyReply.Rpc) {
                Strk20SponsoredShieldReply.Rpc(answer.id, answer.body)
            } else {
                Strk20SponsoredShieldReply.TransportFailure(read.id)
            }
        }

        is Strk20SponsoredShieldStep.Execute -> {
            val answer =
                withContext(NonCancellable) {
                    post(step.id, step.url, step.body, step.deadlineMs, step.maxResponseBytes, sponsor = true)
                }
            if (answer is PrivacyReply.Http) {
                Strk20SponsoredShieldReply.Http(answer.id, answer.status, answer.body)
            } else {
                Strk20SponsoredShieldReply.TransportFailure(step.id)
            }
        }

        // Terminal steps never reach here (the loop returns them).
        else -> {
            throw Strk20ProofException.Refused()
        }
    }

/**
 * Whether the sponsor's quote or execute may post to [url]: [strk20Allowed]'s rules under the
 * sponsor route on the gateway's host (a sibling of the gateway directory). Neither body carries
 * the viewing key.
 */
fun strk20SponsorAllowed(
    url: String,
    gateway: String?,
): Boolean {
    val home = gateway?.let { runCatching { URI(it) }.getOrNull() }
    val uri = runCatching { URI(url) }.getOrNull()
    return home != null &&
        uri?.host != null &&
        uri.host == home.host &&
        uri.port == home.port &&
        strk20Allowed(url, "https://${uri.host}$SPONSOR_ROUTE")
}
