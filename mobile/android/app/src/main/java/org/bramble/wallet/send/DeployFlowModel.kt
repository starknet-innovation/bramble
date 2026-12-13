package org.bramble.wallet.send

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.bramble.core.AccountRecord
import org.bramble.core.DeploySponsorship
import org.bramble.core.DeploymentState
import org.bramble.core.FeeAmount
import org.bramble.core.NetworkInfo
import org.bramble.core.SendException
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.SendStep
import org.bramble.core.SponsoredDeployStep
import org.bramble.core.StepReply
import org.bramble.core.TransferPlan
import org.bramble.core.TxStatus
import org.bramble.core.WalletCore
import org.bramble.wallet.RpcClient
import org.bramble.wallet.RpcPost

/**
 * The standalone Deploy account flow, mirroring the extension's `bindDeploy`: the fee is quoted as
 * soon as the screen opens, so Deploy is a decision made with the figure in view. One press
 * submits under the quoted fee; with no figure in hand (the quote failed, or a submission was
 * refused) the press quotes again and the next press submits, so no fee the person never saw is
 * spent. After submission the receipt says "submitted" and firms up to "deployed" once the chain
 * answers. The core's plan (`prepareDeployment`) does every step exactly as for a send; this only
 * tracks the screen. The plan is bound to the session generation, so a lock voids it; [close]
 * stops it when the screen leaves. Main-thread only.
 *
 * With a [sponsorship] (the account's own screen only) the core is asked once per visit, after
 * the fee, whether the sponsor pays: then the Cost box names [sponsor] and Deploy takes the
 * sponsored route; a decline falls back to the self-paid quote on screen. While an earlier
 * sponsored attempt may still land the screen is [Stage.HELD] and the screen re-checks it.
 */
class DeployFlowModel(
    core: WalletCore,
    private val network: NetworkInfo,
    /** The record the core deploys (OpenZeppelin; the core refuses others), shown as the Ledger's signer. */
    private val account: AccountRecord,
    /** How the plan's bytes move: HTTPS in the app, an offline fixture node in tests. */
    private val transport: RpcPost = RpcClient.https,
    /** Registers each new plan with the store, which cancels it on lock. */
    private val track: (TransferPlan) -> Unit = {},
    /**
     * Opens a new plan for each quote, or null when the core refuses: the account's own deployment
     * unless the caller deploys something else for it (a saved multisig, `prepareMultisigDeployment`).
     */
    private val preparePlan: suspend () -> TransferPlan? = { ownDeployment(core, account) },
    private val sponsorship: SponsoredRoute? = null,
) {
    /** The screen the flow shows. */
    enum class Stage {
        /** The plan is estimating the deployment fee: on open, or on a press with no figure. */
        QUOTING,

        /** Waiting for Deploy: [fee] is the quoted figure, or null after a failure ([problem]). */
        READY,

        /** Deploy was pressed with a figure: the plan signs and posts the deployment once. */
        SUBMITTING,

        /** The node accepted the deployment; [hash] names it and [confirmed] follows the chain. */
        SUBMITTED,

        /** The chain already has this account: nothing to deploy. */
        ALREADY_DEPLOYED,

        /** An earlier sponsored attempt may still land: no Deploy, no Cost box, re-checked. */
        HELD,
    }

    /** The current screen. */
    var stage by mutableStateOf(Stage.QUOTING)
        private set

    /** The quoted maximum deployment fee; null until quoted, and after a failure. */
    var fee by mutableStateOf<FeeAmount?>(null)
        private set

    /** Why the last quote or submission failed, in the extension's copy; null otherwise. */
    var problem by mutableStateOf<String?>(null)
        private set

    /** The deployment's transaction hash once it was sent (or a failure reports one). */
    var hash by mutableStateOf<String?>(null)
        private set

    /** True once the chain accepted or pre-confirmed the submitted deployment. */
    var confirmed by mutableStateOf(false)
        private set

    /** Who pays when the sponsor offered this deployment; null when the fee is the person's. */
    var sponsor by mutableStateOf<String?>(null)
        private set

    private var driver: SendDriver? = null
    private val sponsored = sponsorship?.let(::SponsoredDeploySession)
    private var closed = false

    /**
     * Opens the screen: an account the store already judged [DeploymentState.DEPLOYED] has
     * nothing to quote, as the extension's disabled "Account already deployed"; any other state
     * is quoted at once.
     */
    suspend fun open(deployment: DeploymentState) {
        if (deployment == DeploymentState.DEPLOYED) {
            stage = Stage.ALREADY_DEPLOYED
        } else {
            quote()
        }
    }

    /** The Deploy button: submits under the quoted fee, or quotes again when there is none. */
    suspend fun deploy() {
        when {
            stage != Stage.READY -> return
            fee == null -> quote()
            sponsored?.offer != null -> submitSponsored()
            else -> submit()
        }
    }

    /**
     * Stops the open plan and offer; [leaving] marks the screen gone. A sponsored submission
     * already out is left to finish (cancelling it would leave the core's hold standing with no
     * row for its hash); [submitSponsored] closes the plan after.
     */
    fun close(leaving: Boolean = true) {
        if (leaving) closed = true
        if (sponsored?.submitting == true) return
        sponsored?.cancel()
        sponsor = null
        driver?.plan?.cancel()
        driver = null
    }

    /** Opens a new deployment plan and runs it to its review: the fee, or "already deployed". */
    private suspend fun quote() {
        close(leaving = false)
        fee = null
        problem = null
        stage = Stage.QUOTING
        // Locked, or a record the core will not deploy: nothing was prepared.
        val plan = preparePlan() ?: return failQuote()
        track(plan)
        val started = SendDriver(plan, network, transport, account).also { driver = it }
        val step = started.runOrNull(StepReply.Start)
        // A plan closed while estimating (dismissal, a lock) reports nothing.
        if (driver !== started) return
        val review = plan.currentReview()
        val quoted = review?.deploymentFee
        when {
            step !is SendStep.Review || review == null -> {
                failQuote()
            }

            review.alreadyDeployed -> {
                stage = Stage.ALREADY_DEPLOYED
            }

            quoted == null -> {
                failQuote()
            }

            else -> {
                fee = quoted
                stage = Stage.READY
                // Asked once per visit with the fee in hand; a press made before the answer lands
                // deploys as the screen showed it then.
                val offer = sponsored?.ask(plan, started) as? SponsoredDeployStep.Offer
                if (stage == Stage.READY && driver === started) {
                    when (offer?.sponsorship) {
                        DeploySponsorship.AVAILABLE -> sponsor = offer.sponsor
                        DeploySponsorship.HELD -> hold()
                        else -> Unit
                    }
                } else {
                    // Pressed or left meanwhile: the late offer is never shown, so end it (as iOS does).
                    sponsored?.cancel()
                }
            }
        }
    }

    /** The sponsored Deploy: nothing is signed and no fee is the person's. */
    private suspend fun submitSponsored() {
        val driver = driver
        val session = sponsored
        if (driver == null || session == null) return
        sponsor = null
        stage = Stage.SUBMITTING
        // Leaving mid-submit cancels this caller once the core has its answer: close the plan then.
        val step =
            try {
                session.submit(driver)
            } finally {
                if (closed) close()
            }
        if (closed) return
        val failure = (step as? SponsoredDeployStep.Failed)?.message
        when {
            step is SponsoredDeployStep.Submitted -> {
                close(leaving = false)
                hash = step.transactionHash
                stage = Stage.SUBMITTED
                confirmed = session.awaitDeployed { stage == Stage.SUBMITTED && !closed }
            }

            // Nothing was sent: the self-paid quote still on screen stands.
            step == SponsoredDeployStep.Declined -> {
                stage = Stage.READY
            }

            step is SponsoredDeployStep.OutcomeUnknown || failure == SendCopy.failureDeploymentInProgress -> {
                hold()
            }

            failure == ALREADY_DEPLOYED_MESSAGE -> {
                quote()
            }

            else -> {
                close(leaving = false)
                fee = null
                problem = sponsoredDeployFailure(step)
                stage = Stage.READY
            }
        }
    }

    /** The hold: one sentence, no Deploy, no Cost box; the screen runs [watchHold] while shown. */
    private fun hold() {
        close(leaving = false)
        fee = null
        problem = null
        stage = Stage.HELD
    }

    /**
     * Re-checks every 5 s while held: the chain showing the account deployed repaints it deployed;
     * the hold ending brings back the self-paid quote (the sponsor is not asked again).
     */
    suspend fun watchHold() {
        val session = sponsored ?: return
        while (stage == Stage.HELD && !closed) {
            delay(SPONSORED_RECHECK_MS)
            val plan = preparePlan() ?: continue
            track(plan)
            // Held as the model's plan meanwhile, so leaving mid-read (close) cancels it.
            val started = SendDriver(plan, network, transport, account).also { driver = it }
            val review = session.recheck(plan, started)?.takeIf { stage == Stage.HELD && !closed }
            if (review?.deploymentFee == null || review.alreadyDeployed) close(leaving = false)
            when {
                // The hold stands, or nothing could be read: re-check again.
                review == null -> {}

                review.alreadyDeployed -> {
                    stage = Stage.ALREADY_DEPLOYED
                }

                // The hold is over: the fresh self-paid quote, or the quote-failed state as iOS and
                // the extension's `quote(false)` show it.
                else -> {
                    fee = review.deploymentFee
                    problem = if (fee == null) SendCopy.deployEstimateFailed else null
                    stage = Stage.READY
                }
            }
        }
    }

    /** Confirms the quoted deployment: the plan signs it, posts it once, then watches the chain. */
    private suspend fun submit() {
        val driver = driver ?: return quote()
        stage = Stage.SUBMITTING
        when (val step = driver.runOrNull(StepReply.Confirm)) {
            null -> {
                // Closed after the signed write may have left: the core says so, with its hash.
                failSubmission(driver.plan.interruptedFailure() ?: SendFailure(SendFailureCode.LOCKED, null, null))
            }

            is SendStep.Broadcast -> {
                hash = step.hash
                stage = Stage.SUBMITTED
                // Only the chain's acceptance firms up the receipt.
                val finished = driver.runOrNull(StepReply.Proceed) as? SendStep.Finished
                when (finished?.status?.takeIf { this.driver === driver }) {
                    TxStatus.ACCEPTED, TxStatus.PRECONFIRMED -> confirmed = true
                    TxStatus.REJECTED -> problem = SendCopy.rejectedMessage
                    TxStatus.REVERTED -> problem = SendCopy.revertedMessage
                    TxStatus.PENDING, null -> Unit
                }
            }

            is SendStep.Failed -> {
                failSubmission(step.failure)
            }

            else -> {
                failSubmission(SendFailure(SendFailureCode.NODE_ERROR, null, null))
            }
        }
    }

    /** The quote could not be fetched: the screen says so and Deploy quotes again. */
    private fun failQuote() {
        close(leaving = false)
        problem = SendCopy.deployEstimateFailed
        stage = Stage.READY
    }

    /** The submission was refused: its reason shows, and the next press quotes afresh. */
    private fun failSubmission(failure: SendFailure) {
        // A sponsored attempt's hold refused it before anything was signed.
        if (failure.code == SendFailureCode.DEPLOYMENT_IN_PROGRESS && failure.hash == null) return hold()
        close(leaving = false)
        fee = null
        problem = SendFailureText.message(failure)
        hash = failure.hash
        stage = Stage.READY
    }
}

/** Runs the plan from [reply]; null when it refused the step (`PlanClosed` after a lock). */
private suspend fun SendDriver.runOrNull(reply: StepReply): SendStep? =
    try {
        run(reply)
    } catch (ignored: SendException) {
        null
    }

/** [account]'s own deployment plan from the core, or null when it refuses (locked, or not deployable). */
private suspend fun ownDeployment(
    core: WalletCore,
    account: AccountRecord,
): TransferPlan? =
    try {
        withContext(Dispatchers.Default) { core.prepareDeployment(account.id) }
    } catch (ignored: SendException) {
        null
    }
