package org.bramble.wallet.send

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.bramble.core.AccountRecord
import org.bramble.core.NetworkInfo
import org.bramble.core.RecoveryReview
import org.bramble.core.RecoveryStep
import org.bramble.core.SendException
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.TransferPlan
import org.bramble.core.WalletCore
import org.bramble.core.recoveryRefusalMessage
import org.bramble.wallet.RpcClient
import org.bramble.wallet.RpcPost
import org.bramble.wallet.ui.wallet.RecoveryCopy

/** `RECOVERY_CONFIRM_TTL_MS`: how long an armed confirmation stays up. */
const val RECOVERY_CONFIRM_TTL_MS = 60_000L

/**
 * The read-only Home flag's recovery action (`bindRecoverAccount` in `recovery-ui.ts`): removing a
 * Braavos 2FA signer or a Ready guardian with the recovery phrase. Consequential, so it is a review
 * followed by an explicit confirmation: the first press runs the core's recovery plan to its review
 * and arms the confirmation, which states the consequence, the timing, who can still cancel, and
 * the maximum fee. Confirm is the acknowledgement and submits exactly that plan; the core re-checks
 * the chain at submit and refuses if the step changed. The armed confirmation never outlives its
 * review: it resets on Cancel, after [ttlMs] (on [scope]), and when the caller drops it (an
 * account, network or verdict change). A broadcast is never retried; a retry starts from a new
 * review. Once Confirm starts a submission it runs to its end even if the caller is cancelled, so
 * a signed write is never abandoned mid-post and the model always returns to [Stage.Idle] with
 * the plan closed. Main-thread only.
 */
class RecoveryFlowModel(
    core: WalletCore,
    private val network: NetworkInfo,
    private val account: AccountRecord,
    /** The step the plan is opened for (from the latest verdict). */
    val step: RecoveryStep,
    private val scope: CoroutineScope,
    /** How the plan's bytes move: HTTPS in the app, a fixture node in tests. */
    private val transport: RpcPost = RpcClient.https,
    private val ttlMs: Long = RECOVERY_CONFIRM_TTL_MS,
    /** Registers each plan with the store, which cancels it on lock. */
    private val track: (TransferPlan) -> Unit = {},
) {
    /** Where the action stands. */
    sealed interface Stage {
        /** The flag shows its action. */
        data object Idle : Stage

        /** Running the plan to its review. */
        data object Reviewing : Stage

        /** The confirmation is up, stating [review]. */
        data class Armed(
            val review: RecoveryReview,
        ) : Stage

        /** Confirm was pressed: the plan signs and posts once. */
        data object Submitting : Stage
    }

    /**
     * A finished submission's toast.
     *
     * @property message the toast's text.
     * @property succeeded whether it reports success (the success tone) or a failure.
     */
    data class Outcome(
        val message: String,
        val succeeded: Boolean,
    )

    /** Where the action stands; the card shows the confirmation only while [Stage.Armed]. */
    var stage by mutableStateOf<Stage>(Stage.Idle)
        private set

    private val prepare: suspend () -> TransferPlan = {
        withContext(Dispatchers.Default) { core.prepareRecovery(account.id, step) }
    }
    private var driver: SendDriver? = null
    private var expiry: Job? = null

    /**
     * Runs the plan to its review and arms the confirmation. Null once armed; otherwise the error
     * toast: the core's refusal sentence when it gave one, else "Couldn't review the recovery".
     */
    suspend fun review(): String? {
        if (stage != Stage.Idle) return null
        stage = Stage.Reviewing
        return try {
            arm(prepare())
        } catch (refused: SendException) {
            // Only `prepare` throws here: `arm` advances the plan through `advance`, which never does.
            stage = Stage.Idle
            refusalText((refused as? SendException.RecoveryRefused)?.reason)
        }
    }

    /** Runs [plan] to its review and arms it; null once armed (or when dropped meanwhile), else the toast. */
    private suspend fun arm(plan: TransferPlan): String? {
        track(plan)
        val started = SendDriver(plan, network, transport, account).also { driver = it }
        val next = advance(started, StepReply.Start)
        val review = plan.recoveryReview()
        val armable = next is SendStep.Review && plan.currentReview()?.canConfirm == true && review != null
        // Dropped while the review was in flight: never arm a confirmation nobody asked for.
        val dropped = stage != Stage.Reviewing || driver !== started
        return when {
            dropped -> {
                null
            }

            armable && review != null -> {
                stage = Stage.Armed(review)
                expiry =
                    scope.launch {
                        delay(ttlMs)
                        cancel()
                    }
                null
            }

            else -> {
                close()
                stage = Stage.Idle
                reviewFailureText((next as? SendStep.Failed)?.failure)
            }
        }
    }

    /** Submits the armed plan; null when nothing is armed. The confirmation is spent either way. */
    suspend fun confirm(): Outcome? {
        val armed = stage as? Stage.Armed
        val driver = driver
        if (armed == null || driver == null) return null
        expiry?.cancel()
        expiry = null
        stage = Stage.Submitting
        // Not cancellable once started: the signed write may already be posting, and the plan must
        // be closed and the stage reset whatever happens to the caller.
        return withContext(NonCancellable) {
            try {
                submit(driver, armed.review)
            } finally {
                close()
                stage = Stage.Idle
            }
        }
    }

    private suspend fun submit(
        driver: SendDriver,
        review: RecoveryReview,
    ): Outcome =
        when (val step = advance(driver, StepReply.Confirm)) {
            null -> {
                // Closed after the signed write may have left: the core says so, with its hash.
                Outcome(
                    driver.plan.interruptedFailure()?.let(SendFailureText::message) ?: RecoveryCopy.submitFailed,
                    false,
                )
            }

            is SendStep.Broadcast -> {
                Outcome(submittedMessage(review), true)
            }

            is SendStep.Failed -> {
                Outcome(SendFailureText.message(step.failure), false)
            }

            else -> {
                Outcome(RecoveryCopy.submitFailed, false)
            }
        }

    /** Cancel, the expiry, or a change that drops the confirmation. A submission in flight finishes. */
    fun cancel() {
        if (stage == Stage.Submitting) return
        close()
        stage = Stage.Idle
    }

    private fun close() {
        expiry?.cancel()
        expiry = null
        driver?.plan?.cancel()
        driver = null
    }

    /** Runs [driver] from [reply]; null when the plan refused the step (closed by a cancel or lock). */
    private suspend fun advance(
        driver: SendDriver,
        reply: StepReply,
    ): SendStep? =
        try {
            driver.run(reply)
        } catch (ignored: SendException) {
            null
        }
}

/** The extension's sentence for a recovery refusal's [reason] id, else "Couldn't review the recovery". */
private fun refusalText(reason: String?): String = reason?.let(::recoveryRefusalMessage) ?: RecoveryCopy.reviewFailed

/**
 * A review that stopped short of its confirmation: a recovery refusal's own sentence, any other
 * failure as the send flow words it (`errorDetails` in `recovery-ui.ts`: the node's error, for
 * one), and "Couldn't review the recovery" when the plan stopped without a failure.
 */
internal fun reviewFailureText(failure: SendFailure?): String =
    when {
        failure == null -> RecoveryCopy.reviewFailed
        failure.code == SendFailureCode.RECOVERY_REFUSED -> refusalText(failure.detail)
        else -> SendFailureText.message(failure)
    }

/**
 * What a change of account, network or verdict (or leaving Home) leaves of [model]: an armed or
 * reviewing action is cancelled, closing its plan, and dropped; a submission in flight is kept
 * until it ends.
 */
fun droppedRecovery(model: RecoveryFlowModel?): RecoveryFlowModel? {
    model?.cancel()
    return model?.takeIf { it.stage == RecoveryFlowModel.Stage.Submitting }
}

/** `submittedCopy`: the success toast per step. */
fun submittedMessage(review: RecoveryReview): String =
    when (review.step) {
        RecoveryStep.TWO_FACTOR -> RecoveryCopy.braavosStarted
        RecoveryStep.GUARDIAN_COMPLETE -> RecoveryCopy.guardianRemoved
        RecoveryStep.GUARDIAN_START -> RecoveryCopy.removalStarted
    }
