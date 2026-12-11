package org.bramble.wallet.privacy

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyException
import org.bramble.core.PrivacyState
import org.bramble.core.SendAmountError
import org.bramble.core.SendException
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.Strk20MaturityException
import org.bramble.core.Strk20Progress
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofSessionInterface
import org.bramble.core.Strk20ProofStep
import org.bramble.core.TransferPlan
import org.bramble.core.TransferReview
import org.bramble.core.TxStatus
import org.bramble.core.formatTokenAmount
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.send.SendDriver
import org.bramble.wallet.send.SendFailureText
import kotlin.coroutines.cancellation.CancellationException

/**
 * What the activation review shows (`preparationDetails` in `privacy-views.ts`). No pool fee: the
 * core re-reads it before approving and its registration review does not carry the figure it signs
 * (docs/privacy.md §11), so a fee read earlier could differ from the one approved.
 *
 * @property maxFee the quoted network fee; null when the estimate failed.
 * @property poolFee the pool fee the registration approves, in STRK (`Review.pool_fee_fri`).
 * @property pool the pool address, for Technical details.
 * @property network the network's display name.
 * @property summary the reviewed call, in the core's words.
 * @property canConfirm whether the core lets the plan be confirmed.
 */
data class ActivationReview(
    val maxFee: String?,
    val poolFee: String?,
    val pool: String?,
    val network: String,
    val summary: String,
    val canConfirm: Boolean,
)

/** Activation's stages: proving, review, working, then success or failure. */
sealed interface ActivationStage {
    /** The core is preparing the registration proof. */
    data object Proving : ActivationStage

    /** The quoted review, waiting for Confirm. */
    data class Review(
        /** What the review shows. */
        val review: ActivationReview,
    ) : ActivationStage

    /** Signed and broadcast, waiting for the chain. */
    data object Working : ActivationStage

    /** The chain accepted the registration. */
    data object Success : ActivationStage

    /** Not registered; [unknown] is the extension's warning severity (the write may be on chain). */
    data class Failure(
        /** The friendly reason. */
        val message: String,
        /** Whether the write may have reached the chain. */
        val unknown: Boolean,
        /** False when trying again cannot succeed (an earlier write no check can confirm). */
        val retry: Boolean = true,
    ) : ActivationStage
}

/**
 * Activation, twin of the iOS `Strk20Activation`: the core prepares the registration proof,
 * [Strk20ProofDriver] relays it, and the review is an ordinary send plan quoted and broadcast by
 * [SendDriver] on the node that proved the chain. Nothing is signed before [confirm]; [close]
 * cancels the plan, and cancelling [start]'s coroutine cancels the proof session.
 */
class Strk20Activation(
    /** Opens the core's registration session (`prepareStrk20Registration`) for the account. */
    private val prepare: () -> Strk20ProofSessionInterface,
    private val network: NetworkInfo,
    private val proof: () -> Strk20ProofDriver,
    /** The settled reading the journey started from (pool and pool fee). */
    private val reading: PrivacyState?,
    private val track: (TransferPlan) -> Unit,
    /** Runs once the chain accepts the registration. */
    private val registered: suspend () -> Unit,
) {
    /** The stage on screen. */
    var stage: ActivationStage by mutableStateOf(ActivationStage.Proving)
        private set

    /** The core's last reported proving phase; null until it reports one. */
    var progress: Strk20Progress? by mutableStateOf(null)
        private set

    private var driver: SendDriver? = null

    /** A run in flight: a second tap on Try again does not open a second proof session. */
    private var busy = false

    /** Proves the registration and quotes it; a no-op while a run is in flight. */
    suspend fun start() {
        if (busy) return
        busy = true
        try {
            prove()
        } finally {
            busy = false
        }
    }

    private suspend fun prove() {
        close()
        stage = ActivationStage.Proving
        progress = null
        val prover = proof()
        try {
            val step = prover.prepare(prepare()) { progress = it }
            val reviewed = step as? Strk20ProofStep.Review ?: return fail(null)
            val plan = reviewed.plan
            track(plan)
            // No account record: activation never runs for a Ledger account (the core's Ledger blocker).
            val send = SendDriver(plan, prover.endpoint)
            driver = send
            when (val quoted = send.run(StepReply.Start)) {
                is SendStep.Review -> {
                    plan.currentReview()?.let { stage = ActivationStage.Review(details(it, reviewed.poolFeeFri)) }
                        ?: fail(null)
                }

                is SendStep.Failed -> {
                    fail(quoted.failure)
                }

                else -> {
                    fail(null)
                }
            }
        } catch (cancelled: CancellationException) {
            close()
            throw cancelled
        } catch (refused: Strk20ProofException) {
            close()
            stage = ActivationStage.Failure(strk20Message(refused), unknown = false, retry = strk20Retries(refused))
        } catch (_: SendException.Locked) {
            fail(WALLET_LOCKED)
        } catch (_: SendException) {
            fail(null)
        }
    }

    /** "Activate private balances": signs and broadcasts the reviewed plan, then waits for the chain. */
    suspend fun confirm() {
        val send = driver ?: return
        if (stage !is ActivationStage.Review) return
        stage = ActivationStage.Working
        val outcome =
            runCatching {
                when (val step = send.run(StepReply.Confirm)) {
                    is SendStep.Broadcast -> settle(send.run(StepReply.Proceed))
                    is SendStep.Failed -> fail(step.failure)
                    else -> fail(SendFailure(SendFailureCode.NODE_ERROR, null))
                }
            }
        if (outcome.isFailure) fail(send.plan.interruptedFailure() ?: SendFailure(SendFailureCode.LOCKED, null))
        if (stage == ActivationStage.Success) registered()
    }

    /** Closes the open plan (the screen left, or a new attempt starts). */
    fun close() {
        driver?.plan?.cancel()
        driver = null
    }

    private fun details(
        review: TransferReview,
        poolFeeFri: String,
    ) = ActivationReview(
        maxFee = review.fee?.display,
        poolFee = strkFromFri(poolFeeFri),
        pool = reading?.poolAddress,
        network = network.name.removePrefix("Starknet "),
        summary = review.summary,
        canConfirm = review.canConfirm,
    )

    /** The chain's answer: accepted is Registered; pending is status unknown, never success. */
    private fun settle(step: SendStep) {
        val status = (step as? SendStep.Finished)?.status
        when (status) {
            TxStatus.ACCEPTED, TxStatus.PRECONFIRMED -> {
                driver = null
                stage = ActivationStage.Success
            }

            TxStatus.PENDING -> {
                fail(SendFailure(SendFailureCode.SUBMISSION_INDETERMINATE, (step as SendStep.Finished).hash))
            }

            TxStatus.REJECTED -> {
                fail(SendCopy.rejectedMessage)
            }

            TxStatus.REVERTED -> {
                fail(SendCopy.revertedMessage)
            }

            null -> {
                fail(null)
            }
        }
    }

    private fun fail(failure: SendFailure) {
        driver = null
        stage =
            ActivationStage.Failure(SendFailureText.message(failure), SendFailureText.mayHaveReachedChain(failure.code))
    }

    private fun fail(raw: String?) {
        close()
        stage = ActivationStage.Failure(friendlyError(raw.orEmpty()), unknown = false)
    }
}

/** STRK's decimals, the scale of a FRI amount. */
private const val FRI_DECIMALS: UByte = 18u

/** `formatFri` keeps at most six fraction digits. */
private const val FRI_FRACTION_DIGITS: UByte = 6u

/**
 * `formatFri`: a FRI amount (`0x` hex, as the read reports it, or base 10, as the shield review
 * does) as STRK; null for zero or a malformed amount.
 */
fun strkFromFri(fri: String): String? =
    (if (fri.startsWith("0x")) fri.removePrefix("0x").toBigIntegerOrNull(HEX) else fri.toBigIntegerOrNull())
        ?.takeIf { it.signum() > 0 }
        ?.let { raw ->
            runCatching { "${formatTokenAmount(raw.toString(), FRI_DECIMALS, FRI_FRACTION_DIGITS)} STRK" }.getOrNull()
        }

private const val HEX = 16

/** The extension's copy for a refusal: [friendlyError] over the text its catalog keys on. */
fun strk20Message(error: Strk20ProofException): String = friendlyError(rawStrk20Refusal(error).orEmpty())

/**
 * Whether trying again can succeed. Not after an earlier write no check can confirm: that needs
 * "Unlock private transactions" in Settings (docs/privacy.md §11).
 */
fun strk20Retries(error: Strk20ProofException): Boolean =
    !(error is Strk20ProofException.Maturity && error.error is Strk20MaturityException.Stranded)

/**
 * The text the extension's `friendlyError` reads for a refusal, so [friendlyError] gives the
 * extension's copy: its own message where its catalog has one, else the core's `Display`. Null
 * reads the generic fallback.
 */
fun rawStrk20Refusal(error: Strk20ProofException): String? =
    when (error) {
        is Strk20ProofException.Maturity -> maturityRaw(error.error)
        is Strk20ProofException.Privacy -> PRIVACY_RAW[error.error::class]
        is Strk20ProofException.InvalidShieldAmount -> amountCopy(error.reason)
        is Strk20ProofException.Send -> sendRaw(error.error)
        else -> STRK20_REFUSALS[error::class]
    }

private const val WALLET_LOCKED = "wallet locked"
private const val STRK20_DOWN = "strk20 services unavailable"
private const val PRIOR_WRITE =
    "$STRK20_DOWN: an earlier private transaction from this account may still be in progress"

private fun maturityRaw(error: Strk20MaturityException): String =
    when (error) {
        is Strk20MaturityException.Unresolved -> {
            PRIOR_WRITE
        }

        is Strk20MaturityException.Stranded -> {
            "$PRIOR_WRITE, and no check can confirm it"
        }

        is Strk20MaturityException.WaitExceeded -> {
            "$STRK20_DOWN: waiting for pool maturity did not finish within ${error.seconds} s"
        }

        else -> {
            STRK20_DOWN
        }
    }

internal fun sendRaw(error: SendException): String? =
    when (error) {
        is SendException.InvalidAmount -> amountCopy(error.reason)
        is SendException.Locked -> WALLET_LOCKED
        else -> null
    }

internal fun amountCopy(reason: SendAmountError): String =
    when (reason) {
        SendAmountError.NOT_POSITIVE -> SendCopy.amountGate
        SendAmountError.TOO_MANY_DECIMALS -> SendCopy.amountTooManyDecimals
        else -> SendCopy.amountInvalid
    }

private val PRIVACY_RAW =
    mapOf(
        PrivacyException.Locked::class to WALLET_LOCKED,
        PrivacyException.LedgerAccount::class to "Private balances are not available for Ledger accounts",
        PrivacyException.NotConfigured::class to "Private balances are not configured for this network",
    )

private val STRK20_REFUSALS =
    mapOf(
        Strk20ProofException.WaitExceeded::class to "STRK20 proof preparation exceeded its time budget",
        Strk20ProofException.WrongChain::class to "The RPC reported a different network",
        Strk20ProofException.AlreadyRegistered::class to "Private balances are already active",
        Strk20ProofException.ServiceUnavailable::class to STRK20_DOWN,
        Strk20ProofException.RateLimited::class to "$STRK20_DOWN (rate limited; retry shortly)",
        Strk20ProofException.PrivacyLeak::class to "strk20 privacy leak",
        Strk20ProofException.InvalidShieldRecipient::class to "Enter a valid Starknet address",
        Strk20ProofException.UnknownShieldToken::class to "Unknown shield token",
        Strk20ProofException.ShieldAmountOutsideField::class to "Amount is outside the Starknet field range",
        Strk20ProofException.PoisonedShieldRecipient::class to "This recipient resembles a trusted address",
        Strk20ProofException.ShieldAccountUndeployed::class to "Deploy the account before shielding",
        Strk20ProofException.ShieldSenderUnregistered::class to "Activate private balances before shielding an asset",
        Strk20ProofException.ShieldRecipientUnregistered::class to "The recipient has not activated private balances",
        Strk20ProofException.OtherWallet::class to PrivacyCopy.otherWalletAction,
        Strk20ProofException.RegistrationUnchecked::class to PrivacyCopy.registrationUnchecked,
        Strk20ProofException.InsufficientShieldBalance::class to
            "The public balance cannot cover the shield and its fees",
        Strk20ProofException.ShieldChanged::class to "Private balances changed. Review the shield again.",
        Strk20ProofException.Refused::class to "STRK20 proof preparation was refused",
    )
