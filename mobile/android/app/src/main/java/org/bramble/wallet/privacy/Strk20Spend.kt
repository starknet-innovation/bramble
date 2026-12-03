package org.bramble.wallet.privacy

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.bramble.core.InternalException
import org.bramble.core.PrivacyReply
import org.bramble.core.SendException
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20SpendException
import org.bramble.core.Strk20SpendKind
import org.bramble.core.Strk20SpendReview
import org.bramble.core.Strk20SpendSessionInterface
import org.bramble.core.Strk20SpendStep
import org.bramble.core.TokenInfo
import org.bramble.core.validateRecipient
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.send.SendFailureText
import kotlin.coroutines.cancellation.CancellationException

/** A private spend's stages: the form, preparing, review, working, then the relay's answer. */
sealed interface SpendStage {
    /** Recipient, destination balance and amount. */
    data object Form : SpendStage

    /** The core is reading, pricing and quoting the spend. */
    data object Proving : SpendStage

    /** The frozen review, waiting for Confirm. */
    data class Review(
        /** What the core reviewed. */
        val review: Strk20SpendReview,
    ) : SpendStage

    /** Proving the reviewed action and handing it to the relay. */
    data object Working : SpendStage

    /** The relay took it: a hash, still pending on Starknet (its receipt is not watched here). */
    data class Submitted(
        /** The relay's transaction hash. */
        val hash: String,
    ) : SpendStage

    /** Not sent, or [unknown] (the write may be on chain). */
    data class Failure(
        /** The friendly reason. */
        val message: String,
        /** Whether the write may have reached the chain. */
        val unknown: Boolean,
        /** False when another attempt is refused the same way ([strk20Retries]). */
        val retry: Boolean = true,
    ) : SpendStage
}

/**
 * A private send or unshield of [token] out of this account's private balance, twin of the iOS
 * `Strk20Spend` (the extension's Send with a private source): the core reads, prices, quotes the
 * relay and freezes the review; Confirm proves the reviewed action and hands it to the relay once.
 * Both runs live in [scope], which outlives the screen: [close] abandons a review run, but from
 * Confirm on the run settles the relay's answer whatever the screen does.
 */
class Strk20Spend(
    /** The token being spent. */
    val token: TokenInfo,
    /** This account's address; the form opens on it (an unshield), and the review's sender. */
    val accountAddress: String,
    /** Where [begin] and [submit] run: the store's, so recreation and leaving do not end them. */
    private val scope: CoroutineScope,
    /** Opens the core's session: (amount, recipient, to the public balance) → session. */
    private val prepare: (String, String, Boolean) -> Strk20SpendSessionInterface,
    private val proof: () -> Strk20ProofDriver,
    /** Runs once the relay takes the spend. */
    private val spent: suspend () -> Unit,
    /** The Unix clock, only for the activity row. */
    private val unixMs: () -> ULong = { System.currentTimeMillis().toULong() },
) {
    /** The amount typed, in token units. */
    var amount by mutableStateOf("")

    /** The recipient typed; this account's own address to start. */
    var recipient by mutableStateOf(accountAddress)

    /** True when the value lands in the public balance (an unshield), false for a private send. */
    var toPublic by mutableStateOf(true)

    /** The stage on screen. */
    var stage: SpendStage by mutableStateOf(SpendStage.Form)
        private set

    /**
     * The core's frozen review once shown; its kind and recipient name the mode from then on. It
     * also carries `feeRevealsSentAsset` and `expiresAtMs` (the core refuses an expired review at
     * Confirm with `ReviewChanged`); neither has a line on screen yet.
     */
    var reviewed: Strk20SpendReview? by mutableStateOf(null)
        private set

    private var session: Strk20SpendSessionInterface? = null
    private var prover: Strk20ProofDriver? = null
    private var work: Job? = null

    /**
     * The extension's mode: only a move to this account's own public balance is an unshield. Once
     * reviewed, the review's kind and recipient decide, not the form.
     */
    val unshields: Boolean
        get() =
            reviewed?.let { it.kind == Strk20SpendKind.UNSHIELD && sameAddress(it.recipient, accountAddress) }
                ?: (toPublic && sameAddress(recipient, accountAddress))

    /** "Review" in [scope], so [close] can abandon it; a no-op unless the form is on screen. */
    fun begin() {
        if (stage != SpendStage.Form || work?.isActive == true) return
        close()
        work = scope.launch { review() }
    }

    /** Reads, prices and quotes the spend until the core's frozen review. */
    suspend fun review() {
        if (stage != SpendStage.Form) return
        stage = SpendStage.Proving
        reviewed = null
        val driver = proof()
        prover = driver
        try {
            val opened = withContext(Dispatchers.Default) { prepare(amount, recipient, toPublic) }
            session = opened
            val first = withContext(Dispatchers.Default) { opened.advance(PrivacyReply.Start(0uL)) }
            val review = (driver.spend(opened, first) as? Strk20SpendStep.Review)?.review ?: return fail(null)
            reviewed = review
            stage = SpendStage.Review(review)
        } catch (cancelled: CancellationException) {
            close()
            throw cancelled
        } catch (refused: Strk20SpendException) {
            fail(refused)
        } catch (refused: Strk20ProofException) {
            fail(Strk20SpendException.Proof(refused))
        } catch (closed: SendException) {
            fail(sendRaw(closed))
        } catch (_: InternalException) {
            fail(null)
        }
    }

    /**
     * "Confirm" in [scope], which [close] leaves running so the relay's answer is settled even
     * when the screen is gone. A no-op unless the review is on screen: the stage leaves the review
     * at once, so a second tap does nothing.
     */
    fun submit() {
        if (stage !is SpendStage.Review) return
        stage = SpendStage.Working
        work = scope.launch { send() }
    }

    /** "Confirm" awaited in place (tests); the same guard as [submit]. */
    suspend fun confirm() {
        if (stage !is SpendStage.Review) return
        stage = SpendStage.Working
        send()
    }

    /**
     * Proves the reviewed action and hands it to the relay once. The session is detached first,
     * so nothing else can cancel it while the relay write is outstanding.
     */
    private suspend fun send() {
        val open = session
        val driver = prover
        session = null
        if (open == null || driver == null) return fail(null)
        try {
            val first = withContext(Dispatchers.Default) { open.confirm(unixMs()) }
            when (val end = driver.spend(open, first)) {
                is Strk20SpendStep.Submitted -> {
                    stage = SpendStage.Submitted(end.transactionHash)
                    spent()
                }

                Strk20SpendStep.OutcomeUnknown -> {
                    val unknown = SendFailureText.message(SendFailure(SendFailureCode.SUBMISSION_INDETERMINATE, null))
                    stage = SpendStage.Failure(unknown, unknown = true, retry = false)
                }

                else -> {
                    fail(null)
                }
            }
        } catch (refused: Strk20SpendException) {
            fail(refused)
        } catch (refused: Strk20ProofException) {
            fail(Strk20SpendException.Proof(refused))
        } catch (closed: SendException) {
            fail(sendRaw(closed))
        } catch (_: InternalException) {
            fail(null)
        }
    }

    /** Back from the review or a failure to the form, closing the session. */
    fun edit() {
        close()
        reviewed = null
        stage = SpendStage.Form
    }

    /**
     * Abandons a review run and closes its session (the screen left, a lock, or a new attempt).
     * Once confirmed it does nothing: the run settles the relay's answer on its own and then
     * refreshes the balances, which leaving the receipt must not cancel.
     */
    fun close() {
        if (stage == SpendStage.Working || stage is SpendStage.Submitted) return
        work?.cancel()
        work = null
        session?.cancel()
        session = null
    }

    private fun fail(raw: String?) {
        close()
        stage = SpendStage.Failure(friendlyError(raw.orEmpty()), unknown = false)
    }

    private fun fail(error: Strk20SpendException) {
        close()
        val retry = (error as? Strk20SpendException.Proof)?.let { strk20Retries(it.error) } ?: true
        stage =
            SpendStage.Failure(friendlyError(rawStrk20Spend(error, toPublic).orEmpty()), unknown = false, retry = retry)
    }
}

/** Two spellings of one address, by the core's canonical form. */
fun sameAddress(
    lhs: String,
    rhs: String,
): Boolean = validateRecipient(lhs)?.let { it == validateRecipient(rhs) } ?: false

/**
 * The text the extension's `friendlyError` reads for a spend refusal, twin of the iOS
 * `Strk20Spend.raw`; where the extension has no line for a core refusal, the core's sentence.
 */
fun rawStrk20Spend(
    error: Strk20SpendException,
    unshield: Boolean,
): String? =
    when (error) {
        is Strk20SpendException.Proof -> {
            rawStrk20Refusal(error.error)
        }

        is Strk20SpendException.InvalidRecipient -> {
            SendCopy.invalidRecipient
        }

        is Strk20SpendException.PoisonedRecipient -> {
            SendCopy.poisonedBlock
        }

        is Strk20SpendException.InvalidAmount -> {
            amountCopy(error.reason)
        }

        is Strk20SpendException.AmountOutsideRange -> {
            SendCopy.amountInvalid
        }

        is Strk20SpendException.AccountUndeployed -> {
            "deploy this account before activating private balances"
        }

        is Strk20SpendException.SenderUnregistered -> {
            "activate private balances before " + if (unshield) "unshielding" else "sending privately"
        }

        is Strk20SpendException.RecipientUnregistered -> {
            "the recipient has not activated private balances"
        }

        is Strk20SpendException.UnknownToken, is Strk20SpendException.InvalidQuote -> {
            if (unshield) "unshielding preparation failed" else "private send preparation failed"
        }

        else -> {
            coreSpendSentence(error)
        }
    }

/** The core's own sentence for the refusals the extension has no line for (copy pending approval). */
private fun coreSpendSentence(error: Strk20SpendException): String? =
    when (error) {
        is Strk20SpendException.InsufficientFunds -> "Shielded funds cannot cover the amount and fee"
        is Strk20SpendException.ReviewChanged -> "Private spend terms expired or changed. Review the payment again."
        is Strk20SpendException.ProofExpired -> "The private proof expired before submission. Review the payment again."
        else -> null
    }
