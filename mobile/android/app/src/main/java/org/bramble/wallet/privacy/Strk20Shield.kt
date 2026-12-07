package org.bramble.wallet.privacy

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.Strk20Progress
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofSessionInterface
import org.bramble.core.Strk20ProofStep
import org.bramble.core.Strk20ShieldPlan
import org.bramble.core.Strk20ShieldReview
import org.bramble.core.Strk20ShieldStep
import org.bramble.core.TokenInfo
import org.bramble.core.TxStatus
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.send.SendFailureText
import kotlin.coroutines.cancellation.CancellationException

/** A shield's stages: amount, proving, review, working, then success or failure. */
sealed interface ShieldStage {
    /** The amount form. */
    data object Amount : ShieldStage

    /** The core is preparing the shield proof. */
    data object Proving : ShieldStage

    /** The quoted shield, waiting for Confirm. */
    data class Review(
        /** What the core reviewed. */
        val review: Strk20ShieldReview,
    ) : ShieldStage

    /** Signed and broadcast, waiting for the chain. */
    data object Working : ShieldStage

    /** The chain accepted the shield. */
    data class Success(
        /** "{amount} {symbol} shielded into your private balance". */
        val receipt: String,
    ) : ShieldStage

    /** Not shielded; [unknown] is the warning severity (the write may be on chain). */
    data class Failure(
        /** The friendly reason. */
        val message: String,
        /** Whether the write may have reached the chain. */
        val unknown: Boolean,
        /** False when another attempt is refused the same way ([strk20Retries]). */
        val retry: Boolean = true,
    ) : ShieldStage
}

/**
 * A self-paid shield of [token] into this account's private balance, twin of the iOS
 * `Strk20Shield`: the core proves it, then hands a `Strk20ShieldPlan` whose send and check steps
 * this model relays on the node that proved the chain. Nothing is signed before [confirm]; [close]
 * cancels the plan. A first shield also activates (`activates`).
 */
class Strk20Shield(
    /** The token being shielded. */
    val token: TokenInfo,
    /** Opens the core's shield session (`prepareStrk20Shield`, recipient null) for an amount. */
    private val prepare: (String) -> Strk20ProofSessionInterface,
    private val proof: () -> Strk20ProofDriver,
    /** Registers the plan so a lock closes it. */
    private val track: (Strk20ShieldPlan) -> Unit,
    /** Runs once the chain accepts the shield. */
    private val shielded: suspend () -> Unit,
) {
    /** The amount typed, in token units. */
    var amount by mutableStateOf("")

    /** The stage on screen. */
    var stage: ShieldStage by mutableStateOf(ShieldStage.Amount)
        private set

    /** The core's last reported proving phase. */
    var progress: Strk20Progress? by mutableStateOf(null)
        private set

    private var plan: Strk20ShieldPlan? = null
    private var prover: Strk20ProofDriver? = null

    /**
     * "Review shield": proves the shield for [amount] and quotes it. A no-op unless the amount is
     * on screen, so a second tap does not open a second proof session; cancelling the caller's
     * coroutine (the screen left) cancels the session.
     */
    suspend fun review() {
        if (stage != ShieldStage.Amount) return
        close()
        stage = ShieldStage.Proving
        progress = null
        val driver = proof()
        prover = driver
        try {
            val step = driver.prepare(prepare(amount)) { progress = it }
            val opened = (step as? Strk20ProofStep.ShieldReview)?.plan ?: return fail(null)
            plan = opened
            track(opened)
            val quoted = relay(StepReply.Start)
            val review = opened.currentReview()
            if (quoted is SendStep.Review && review != null) stage = ShieldStage.Review(review) else settle(quoted)
        } catch (cancelled: CancellationException) {
            close()
            throw cancelled
        } catch (refused: Strk20ProofException) {
            close()
            stage = refusal(refused)
        }
    }

    /** "Confirm and shield": signs and broadcasts the reviewed shield, then waits for the chain. */
    suspend fun confirm() {
        val open = plan ?: return
        if (stage !is ShieldStage.Review) return
        stage = ShieldStage.Working
        val outcome =
            runCatching {
                val step = relay(StepReply.Confirm)
                settle(if (step is SendStep.Broadcast) relay(StepReply.Proceed) else step)
            }
        outcome.exceptionOrNull()?.let { error ->
            val interrupted = open.interruptedFailure()
            // A check refusal (pool fees or balances changed) before anything reached the chain.
            val beforeBroadcast = interrupted == null || !SendFailureText.mayHaveReachedChain(interrupted.code)
            if (error is Strk20ProofException && beforeBroadcast) {
                close()
                stage = refusal(error)
            } else {
                fail(interrupted ?: SendFailure(SendFailureCode.LOCKED, null))
            }
        }
        if (stage is ShieldStage.Success) shielded()
    }

    /** Back from the review to the amount, closing the reviewed plan. */
    fun edit() {
        close()
        stage = ShieldStage.Amount
    }

    /** Closes the open plan. */
    fun close() {
        plan?.cancel()
        plan = null
    }

    /** Relays the plan's send and check steps until it needs the person or ends. */
    private suspend fun relay(initial: StepReply): SendStep {
        val open = plan
        val driver = prover
        if (open == null || driver == null) return SendStep.Failed(SendFailure(SendFailureCode.LOCKED, null))
        var reply = initial
        while (true) {
            reply =
                when (val step = open.advance(reply)) {
                    is Strk20ShieldStep.Check -> driver.check(step.id, step.body, step.deadlineMs)
                    is Strk20ShieldStep.Send -> next(step.step, driver) ?: return closeOnDevice(step.step, open)
                }
        }
    }

    /** The reply to one send step, or null when the step is the person's (review, broadcast, end). */
    private suspend fun next(
        step: SendStep,
        driver: Strk20ProofDriver,
    ): StepReply? =
        when (step) {
            is SendStep.Rpc -> {
                driver.endpoint.exchange(step.id, step.body, step.purpose, step.isWrite)
            }

            is SendStep.Wait -> {
                delay(step.delayMs.toLong())
                StepReply.WaitElapsed
            }

            else -> {
                null
            }
        }

    /** Privacy never runs for a Ledger account (the core's Ledger blocker): a device step closes. */
    private fun closeOnDevice(
        step: SendStep,
        open: Strk20ShieldPlan,
    ): SendStep {
        if (step !is SendStep.Device && step !is SendStep.DeviceRetry) return step
        open.cancel()
        return SendStep.Failed(SendFailure(SendFailureCode.SIGNING_FAILED, null))
    }

    /** Anything but a review: the chain's answer or a failure. Pending is status unknown. */
    private fun settle(step: SendStep) {
        when {
            step is SendStep.Failed -> {
                fail(step.failure)
            }

            step !is SendStep.Finished -> {
                fail(null)
            }

            step.status == TxStatus.ACCEPTED || step.status == TxStatus.PRECONFIRMED -> {
                val reviewed = plan?.currentReview()?.amount ?: amount
                plan = null
                stage =
                    ShieldStage.Success(
                        PrivacyCopy.shieldReceipt.replace("{amount}", reviewed).replace("{symbol}", token.symbol),
                    )
            }

            step.status == TxStatus.PENDING -> {
                fail(SendFailure(SendFailureCode.SUBMISSION_INDETERMINATE, step.hash))
            }

            step.status == TxStatus.REJECTED -> {
                fail(SendCopy.rejectedMessage)
            }

            else -> {
                fail(SendCopy.revertedMessage)
            }
        }
    }

    private fun fail(failure: SendFailure) {
        plan = null
        stage = ShieldStage.Failure(SendFailureText.message(failure), SendFailureText.mayHaveReachedChain(failure.code))
    }

    private fun fail(raw: String?) {
        close()
        stage = ShieldStage.Failure(friendlyError(raw.orEmpty()), unknown = false)
    }
}

/** A core refusal as the failure stage: the extension's copy, and no Try again where it cannot succeed. */
private fun refusal(refused: Strk20ProofException) =
    ShieldStage.Failure(strk20Message(refused), unknown = false, retry = strk20Retries(refused))
