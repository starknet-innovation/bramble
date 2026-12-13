package org.bramble.wallet.send

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.bramble.core.DeploySponsorship
import org.bramble.core.HttpOutcome
import org.bramble.core.SendException
import org.bramble.core.SendStep
import org.bramble.core.SponsoredDeployReply
import org.bramble.core.SponsoredDeployStep
import org.bramble.core.SponsoredDeploymentInterface
import org.bramble.core.StepReply
import org.bramble.core.TransferPlan
import org.bramble.core.TransferReview
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.portfolio.BoundedHttp
import org.bramble.wallet.portfolio.PortfolioTransport
import org.bramble.wallet.privacy.strk20Allowed

/** The one place the sponsor's requests may go (wallet-core's hard-coded relay URLs). */
const val SPONSORED_DEPLOY_ROUTE = "https://wallet.nodes.starknet.org/api/sponsored-deploy/"

/** The core's machine text for an account the chain already shows deployed. */
internal const val ALREADY_DEPLOYED_MESSAGE = "account already deployed"

/**
 * The sponsored route of the account's own Deploy screen (`deploySponsorship`, mobile/docs/gasless.md),
 * twin of the iOS `DeployFlowModel.Sponsorship`. A multisig deployment has none.
 *
 * @property offer the core's offer for a reviewed, unconfirmed plan.
 * @property http moves the sponsor's requests; the core judges every answer.
 * @property deployed re-reads the account's deployment; true once it is on chain.
 */
data class SponsoredRoute(
    val offer: suspend (TransferPlan) -> SponsoredDeploymentInterface,
    val http: PortfolioTransport = BoundedHttp,
    val deployed: suspend () -> Boolean,
)

/**
 * What a sponsored deploy's ending [step] reads when it is not a hold or "already deployed": the
 * core's sentence as the extension shows it (`errorLine`), else "Deployment failed".
 */
fun sponsoredDeployFailure(step: SponsoredDeployStep?): String =
    (step as? SponsoredDeployStep.Failed)?.message?.let { friendlyError(it, SendCopy.deployFailed) }
        ?: SendCopy.deployFailed

/** HTTPS under the sponsor's route, with no credentials, query or `..` (the proof driver's rules). */
fun sponsoredDeployAllowed(url: String): Boolean = strk20Allowed(url, SPONSORED_DEPLOY_ROUTE)

/**
 * Answers [offer]'s reads through [read] (the plan's bound endpoint; "" when it did not answer)
 * and the sponsor's requests through [http] from [reply], until it offers, submits or ends. A
 * request off the sponsor's route is answered as a failed exchange with nothing sent, so the
 * core decides either way. Never cancels [offer].
 */
suspend fun driveSponsoredDeploy(
    offer: SponsoredDeploymentInterface,
    reply: SponsoredDeployReply,
    read: suspend (ULong, String) -> String,
    http: PortfolioTransport,
): SponsoredDeployStep {
    var step = withContext(Dispatchers.Default) { offer.advance(reply) }
    while (true) {
        val next =
            when (val current = step) {
                is SponsoredDeployStep.Rpc -> {
                    SponsoredDeployReply.Rpc(current.id, read(current.id, current.body))
                }

                is SponsoredDeployStep.Http -> {
                    val allowed = sponsoredDeployAllowed(current.request.url)
                    val outcome = if (allowed) http.perform(current.request) else HttpOutcome(0u, null, null, false)
                    SponsoredDeployReply.Http(outcome)
                }

                else -> {
                    return current
                }
            }
        step = withContext(Dispatchers.Default) { offer.advance(next) }
    }
}

/**
 * One Deploy screen's sponsorship, twin of the iOS `DeployFlowModel`'s offer handling: the core is
 * asked once per visit, the available offer is kept for Deploy, and a submission is driven to the
 * core's answer under `NonCancellable`, since cancelling it once confirmed would leave the core's
 * hold standing with no row for its hash. Main-thread only, like the model.
 */
class SponsoredDeploySession(
    private val route: SponsoredRoute,
) {
    private var asked = false

    /** The available offer, waiting for Deploy; null when the fee is the person's. */
    var offer: SponsoredDeploymentInterface? = null
        private set

    /** True while a confirmed submission is out: leaving must not cancel it. */
    var submitting = false
        private set

    /** Asks the core whether the sponsor pays for [plan] (first call per visit only); keeps an available offer. */
    suspend fun ask(
        plan: TransferPlan,
        driver: SendDriver,
    ): SponsoredDeployStep? {
        if (asked) return null
        asked = true
        val candidate = route.offer(plan)
        val step = driveSponsoredDeploy(candidate, SponsoredDeployReply.Start, driver::read, route.http)
        val available = (step as? SponsoredDeployStep.Offer)?.sponsorship == DeploySponsorship.AVAILABLE
        if (available) offer = candidate
        return step
    }

    /** Confirms the kept offer and runs it to the core's answer, whatever happens to the caller. */
    suspend fun submit(driver: SendDriver): SponsoredDeployStep? {
        val confirmed = offer ?: return null
        offer = null
        submitting = true
        // A caller cancelled meanwhile gets CancellationException as this returns: still clear the flag.
        return try {
            withContext(NonCancellable) {
                val now = System.currentTimeMillis().toULong()
                driveSponsoredDeploy(confirmed, SponsoredDeployReply.Confirm(now), driver::read, route.http)
            }
        } finally {
            submitting = false
        }
    }

    /**
     * Whether an earlier attempt's hold still stands for [plan]: the core's offer is read up to
     * its chain read only. A sponsor request means no hold stands, so a re-check never sends one.
     */
    private suspend fun held(
        plan: TransferPlan,
        driver: SendDriver,
    ): Boolean {
        val probe = route.offer(plan)
        var step = withContext(Dispatchers.Default) { probe.advance(SponsoredDeployReply.Start) }
        if (step is SponsoredDeployStep.Rpc) {
            val answer = SponsoredDeployReply.Rpc(step.id, driver.read(step.id, step.body))
            step = withContext(Dispatchers.Default) { probe.advance(answer) }
        }
        probe.cancel()
        return (step as? SponsoredDeployStep.Offer)?.sponsorship == DeploySponsorship.HELD
    }

    /**
     * One re-check while held: [plan] (opened afresh) is quoted, then the core's hold is read.
     * Returns its review once the hold is over (the account deployed, or no hold stands; its fee
     * may be missing); null while it stands or nothing could be read.
     */
    suspend fun recheck(
        plan: TransferPlan,
        driver: SendDriver,
    ): TransferReview? {
        val step =
            try {
                driver.run(StepReply.Start)
            } catch (ignored: SendException) {
                // Closed by a lock mid-read: the hold stands until the next re-check.
                null
            }
        val review = (step as? SendStep.Review)?.let { plan.currentReview() }
        return review?.takeIf { it.alreadyDeployed || !held(plan, driver) }
    }

    /**
     * After a sponsored submit there is no plan to follow: true once the account reads deployed,
     * re-read every 5 s; false if it never does while [watching].
     */
    suspend fun awaitDeployed(watching: () -> Boolean): Boolean {
        // ponytail: a deployment-state poll, not the extension's awaitDeployOutcome on the relay's
        // hash; a reverted sponsored deployment keeps "submitted" until the Activity row settles it.
        var reads = 0
        var deployed = false
        while (!deployed && reads < DEPLOYED_READS && watching()) {
            if (reads > 0) delay(SPONSORED_RECHECK_MS)
            deployed = route.deployed()
            reads += 1
        }
        return deployed
    }

    /** Ends the kept offer, unless a submission is out. */
    fun cancel() {
        if (submitting) return
        offer?.cancel()
        offer = null
    }
}

/** Milliseconds between re-checks while held, and between deployment reads after a sponsored submit. */
const val SPONSORED_RECHECK_MS = 5_000L

/** Deployment reads after a sponsored submit before the receipt stays "submitted". */
private const val DEPLOYED_READS = 36
